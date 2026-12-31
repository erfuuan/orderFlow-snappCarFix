import { createHmac, randomInt } from 'node:crypto';
import {
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { argon2id, hash, verify } from 'argon2';
import { describeError } from '../../common/describe-error.js';
import { RedisService } from '../../infrastructure/redis/redis.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { authTestHooks } from './auth-test.constants.js';
import type { AuthCustomerDto, AuthResponseDto } from './dto/auth-response.dto.js';
import type { ForgotPasswordDto } from './dto/forgot-password.dto.js';
import type { LoginDto } from './dto/login.dto.js';
import type { ResetPasswordDto } from './dto/reset-password.dto.js';
import type { SignupDto } from './dto/signup.dto.js';

const INVALID_CREDENTIALS = 'Invalid phone or password';
const INVALID_OTP = 'Invalid or expired OTP';
const FORGOT_PASSWORD_ACCEPTED = 'If this phone is registered, a reset code was sent';
const RESET_PASSWORD_SUCCESS = 'Password updated';
const OTP_TTL_SECONDS = 120;
const OTP_MAX_ATTEMPTS = 5;

const simulatedPasswordResetOtps = new Map<string, string>();

export function passwordResetOtpKey(phone: string): string {
  return `password-reset-otp:${phone}`;
}

export function passwordResetAttemptsKey(phone: string): string {
  return `password-reset-otp-attempts:${phone}`;
}

export function authTokenVersionKey(customerId: string): string {
  return `auth:tokenver:${customerId}`;
}

export function readSimulatedPasswordResetOtp(phone: string): string | undefined {
  return simulatedPasswordResetOtps.get(phone);
}

export { authTestHooks } from './auth-test.constants.js';

// Verify the OTP hash, count failures, and delete the keys on success or lockout.
const CONSUME_OTP_SCRIPT = `
local stored = redis.call('GET', KEYS[1])
if not stored then
  return -1
end
local attempts = tonumber(redis.call('GET', KEYS[2]) or '0')
if attempts >= tonumber(ARGV[2]) then
  redis.call('DEL', KEYS[1], KEYS[2])
  return -2
end
if stored ~= ARGV[1] then
  local next = redis.call('INCR', KEYS[2])
  local ttl = redis.call('TTL', KEYS[1])
  if next == 1 and ttl > 0 then redis.call('EXPIRE', KEYS[2], ttl) end
  if next >= tonumber(ARGV[2]) then
    redis.call('DEL', KEYS[1], KEYS[2])
    return -2
  end
  return 0
end
redis.call('DEL', KEYS[1], KEYS[2])
return 1
`;

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private dummyPasswordHash = '';

  constructor(
    private readonly customers: CustomersService,
    private readonly jwt: JwtService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyPasswordHash = await hash('orderflow-dummy-password', { type: argon2id });
  }

  async signup(dto: SignupDto): Promise<AuthResponseDto> {
    const passwordHash = await hash(dto.password, { type: argon2id });
    const created = await this.customers.create(
      { firstName: dto.firstName, lastName: dto.lastName, phone: dto.phone },
      passwordHash,
    );
    this.logger.log(`Customer signed up customerId=${created.id}`);
    return this.toAuthResponse(created);
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const customer = await this.customers.findByPhone(dto.phone);
    const passwordHash = customer?.passwordHash ?? this.dummyPasswordHash;
    const matches = await this.verifyPassword(passwordHash, dto.password);

    if (!customer || !customer.passwordHash || !matches) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    await authTestHooks.afterPasswordVerified?.();
    const tokenVersion = await this.readTokenVersion(customer.id);
    const latest = await this.customers.findByPhone(dto.phone);
    if (!latest || latest.id !== customer.id || latest.passwordHash !== customer.passwordHash) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    this.logger.log(`Customer logged in customerId=${customer.id}`);
    return this.toAuthResponse(customer, tokenVersion);
  }

  async getCurrentCustomer(customerId: string): Promise<AuthCustomerDto> {
    const customer = await this.customers.findIdentityById(customerId);
    if (!customer) throw new UnauthorizedException('Authentication required');
    return customer;
  }

  async forgotPassword(dto: ForgotPasswordDto): Promise<{ message: string }> {
    try {
      const customer = await this.customers.findByPhone(dto.phone);
      if (customer?.phone) {
        const otp = String(randomInt(0, 1_000_000)).padStart(6, '0');
        await this.redis.client
          .multi()
          .set(passwordResetOtpKey(dto.phone), this.hashOtp(dto.phone, otp), 'EX', OTP_TTL_SECONDS)
          .set(passwordResetAttemptsKey(dto.phone), '0', 'EX', OTP_TTL_SECONDS)
          .exec();
        this.sendPasswordResetOtp(customer.phone, otp);
      } else {
        this.hashOtp(dto.phone, '000000');
      }
      return { message: FORGOT_PASSWORD_ACCEPTED };
    } catch (error) {
      this.logger.warn(`Password reset OTP could not be stored: ${describeError(error)}`);
      throw new ServiceUnavailableException('Password reset is temporarily unavailable');
    }
  }

  async resetPassword(dto: ResetPasswordDto): Promise<{ message: string }> {
    const submittedHash = this.hashOtp(dto.phone, dto.otp);
    let result: number;
    try {
      result = Number(
        await this.redis.client.eval(
          CONSUME_OTP_SCRIPT,
          2,
          passwordResetOtpKey(dto.phone),
          passwordResetAttemptsKey(dto.phone),
          submittedHash,
          OTP_MAX_ATTEMPTS,
        ),
      );
    } catch (error) {
      this.logger.warn(`Password reset OTP could not be verified: ${describeError(error)}`);
      throw new ServiceUnavailableException('Password reset is temporarily unavailable');
    }

    if (result !== 1) {
      throw new UnauthorizedException(INVALID_OTP);
    }

    await authTestHooks.afterOtpConsumed?.();

    const customer = await this.customers.findByPhone(dto.phone);
    if (!customer) throw new UnauthorizedException(INVALID_OTP);

    const passwordHash = await hash(dto.password, { type: argon2id });
    // Consume-before-update stays: a failed password write may require a new OTP, but concurrent reuse is prevented.
    // The password hash is committed before the token-version increment so a concurrent login cannot
    // authenticate with the old password and then mint a JWT that already carries the new version.
    await authTestHooks.beforePasswordHashUpdate?.();
    await this.customers.updatePasswordHash(customer.id, passwordHash);
    await authTestHooks.afterPasswordHashUpdate?.();
    await this.invalidateSessions(customer.id);
    await authTestHooks.afterSessionsInvalidated?.();
    simulatedPasswordResetOtps.delete(dto.phone);
    this.logger.log(`Customer password reset customerId=${customer.id}`);
    return { message: RESET_PASSWORD_SUCCESS };
  }

  async readTokenVersion(customerId: string): Promise<number> {
    try {
      const raw = await this.redis.client.get(authTokenVersionKey(customerId));
      const parsed = Number(raw ?? 0);
      return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
    } catch (error) {
      this.logger.warn(`Token version check failed because Redis is unavailable: ${describeError(error)}`);
      throw new ServiceUnavailableException('Authentication is temporarily unavailable');
    }
  }

  private async toAuthResponse(
    customer: {
      id: string;
      firstName: string;
      lastName: string;
      phone: string | null;
    },
    tokenVersion?: number,
  ): Promise<AuthResponseDto> {
    const accessToken = await this.jwt.signAsync({
      sub: customer.id,
      tv: tokenVersion ?? (await this.readTokenVersion(customer.id)),
    });
    return {
      accessToken,
      customer: {
        id: customer.id,
        firstName: customer.firstName,
        lastName: customer.lastName,
        phone: customer.phone,
      },
    };
  }

  private async verifyPassword(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  private hashOtp(phone: string, otp: string): string {
    return createHmac('sha256', this.config.getOrThrow<string>('jwt.secret')).update(`${phone}:${otp}`).digest('hex');
  }

  private sendPasswordResetOtp(phone: string, otp: string): void {
    // Demonstration delivery: the simulated code is logged for local, compiled and Docker runs.
    simulatedPasswordResetOtps.set(phone, otp);
    this.logger.log(`Simulated SMS OTP phone=${phone} otp=${otp}`);
  }

  private async invalidateSessions(customerId: string): Promise<void> {
    const key = authTokenVersionKey(customerId);
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.redis.client.incr(key);
        // Keep the version at least as long as the longest allowed access token.
        await this.redis.client.expire(key, 8 * 24 * 60 * 60);
        return;
      } catch (error) {
        lastError = error;
      }
    }
    this.logger.warn(`Session invalidation failed after password reset: ${describeError(lastError)}`);
    throw new ServiceUnavailableException('Password reset is temporarily unavailable');
  }
}
