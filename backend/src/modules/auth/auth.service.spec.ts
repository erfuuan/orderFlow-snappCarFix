import { ConflictException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { argon2id, hash, verify } from 'argon2';
import { AuthService, passwordResetAttemptsKey, passwordResetOtpKey, readSimulatedPasswordResetOtp } from './auth.service.js';
import type { CustomersService } from '../customers/customers.service.js';
import type { RedisService } from '../../infrastructure/redis/redis.service.js';

const customer = {
  id: '11111111-1111-4111-8111-000000000099',
  firstName: 'Erfan',
  lastName: 'Karimi',
  phone: '09121234567',
  passwordHash: '',
  createdAt: new Date('2026-12-30T16:00:00.000Z'),
  updatedAt: new Date('2026-12-30T16:00:00.000Z'),
};

describe('AuthService', () => {
  const customers = {
    create: vi.fn(),
    findByPhone: vi.fn(),
    findIdentityById: vi.fn(),
    updatePasswordHash: vi.fn(),
  };
  const jwt = {
    signAsync: vi.fn().mockResolvedValue('signed-token'),
  };
  const redisStore = new Map<string, string>();
  const redis = {
    client: {
      get: vi.fn(async (key: string) => redisStore.get(key) ?? null),
      incr: vi.fn(async (key: string) => {
        const next = Number(redisStore.get(key) ?? '0') + 1;
        redisStore.set(key, String(next));
        return next;
      }),
      expire: vi.fn(async () => 1),
      multi: vi.fn(() => {
        const ops: Array<() => void> = [];
        const chain = {
          set: (key: string, value: string) => {
            ops.push(() => redisStore.set(key, value));
            return chain;
          },
          exec: async () => {
            for (const op of ops) op();
            return [];
          },
        };
        return chain;
      }),
      eval: vi.fn(async (_script: string, _n: number, otpKey: string, attemptsKey: string, submittedHash: string, maxAttempts: string) => {
        const stored = redisStore.get(otpKey);
        if (!stored) return -1;
        const attempts = Number(redisStore.get(attemptsKey) ?? '0');
        if (attempts >= Number(maxAttempts)) {
          redisStore.delete(otpKey);
          redisStore.delete(attemptsKey);
          return -2;
        }
        if (stored !== submittedHash) {
          const next = attempts + 1;
          redisStore.set(attemptsKey, String(next));
          if (next >= Number(maxAttempts)) {
            redisStore.delete(otpKey);
            redisStore.delete(attemptsKey);
            return -2;
          }
          return 0;
        }
        redisStore.delete(otpKey);
        redisStore.delete(attemptsKey);
        return 1;
      }),
    },
  };
  const config = {
    getOrThrow: vi.fn((key: string): string => {
      if (key === 'jwt.secret') return 'unit-test-jwt-secret-value-32chars';
      if (key === 'nodeEnv') return 'test';
      throw new Error(`Unexpected config ${key}`);
    }),
  };
  const service = new AuthService(
    customers as unknown as CustomersService,
    jwt as unknown as JwtService,
    redis as unknown as RedisService,
    config as unknown as ConfigService,
  );

  beforeEach(async () => {
    vi.clearAllMocks();
    config.getOrThrow.mockImplementation((key: string): string => {
      if (key === 'jwt.secret') return 'unit-test-jwt-secret-value-32chars';
      if (key === 'nodeEnv') return 'test';
      throw new Error(`Unexpected config ${key}`);
    });
    redisStore.clear();
    jwt.signAsync.mockResolvedValue('signed-token');
    customer.passwordHash = await hash('StrongPassword123', { type: argon2id });
    await service.onModuleInit();
  });

  it('signs up a customer, hashes the password, and returns a token', async () => {
    customers.create.mockImplementation(async (_dto, passwordHash: string) => {
      expect(passwordHash.startsWith('$argon2id$')).toBe(true);
      expect(passwordHash).not.toContain('StrongPassword123');
      return { id: customer.id, firstName: customer.firstName, lastName: customer.lastName, phone: customer.phone };
    });

    await expect(
      service.signup({
        firstName: 'Erfan',
        lastName: 'Karimi',
        phone: '09121234567',
        password: 'StrongPassword123',
      }),
    ).resolves.toEqual({
      accessToken: 'signed-token',
      customer: {
        id: customer.id,
        firstName: customer.firstName,
        lastName: customer.lastName,
        phone: customer.phone,
      },
    });
    expect(jwt.signAsync).toHaveBeenCalledWith({ sub: customer.id, tv: 0 });
  });

  it('returns 409 when signup uses an existing phone', async () => {
    customers.create.mockRejectedValue(new ConflictException('A customer with this phone already exists'));
    await expect(
      service.signup({
        firstName: 'Erfan',
        lastName: 'Karimi',
        phone: '09121234567',
        password: 'StrongPassword123',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('logs in with a valid password', async () => {
    customers.findByPhone.mockResolvedValue(customer);
    await expect(service.login({ phone: '09121234567', password: 'StrongPassword123' })).resolves.toEqual({
      accessToken: 'signed-token',
      customer: {
        id: customer.id,
        firstName: customer.firstName,
        lastName: customer.lastName,
        phone: customer.phone,
      },
    });
  });

  it('rejects login when the password hash changes after verification', async () => {
    customers.findByPhone
      .mockResolvedValueOnce(customer)
      .mockResolvedValueOnce({ ...customer, passwordHash: `${customer.passwordHash}-rotated` });
    await expect(service.login({ phone: '09121234567', password: 'StrongPassword123' })).rejects.toMatchObject({
      response: { message: 'Invalid phone or password' },
    });
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('rejects an invalid password with a generic error', async () => {
    customers.findByPhone.mockResolvedValue(customer);
    await expect(service.login({ phone: '09121234567', password: 'WrongPassword' })).rejects.toMatchObject({
      response: { message: 'Invalid phone or password' },
    });
  });

  it('rejects an unknown customer with the same generic error', async () => {
    customers.findByPhone.mockResolvedValue(null);
    await expect(service.login({ phone: '09120000000', password: 'StrongPassword123' })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(service.login({ phone: '09120000000', password: 'StrongPassword123' })).rejects.toMatchObject({
      response: { message: 'Invalid phone or password' },
    });
  });

  it('rejects a customer without a password hash', async () => {
    customers.findByPhone.mockResolvedValue({ ...customer, passwordHash: null });
    await expect(service.login({ phone: customer.phone, password: 'StrongPassword123' })).rejects.toMatchObject({
      response: { message: 'Invalid phone or password' },
    });
  });

  it('returns the current customer without passwordHash', async () => {
    customers.findIdentityById.mockResolvedValue({
      id: customer.id,
      firstName: customer.firstName,
      lastName: customer.lastName,
      phone: customer.phone,
    });
    await expect(service.getCurrentCustomer(customer.id)).resolves.toEqual({
      id: customer.id,
      firstName: customer.firstName,
      lastName: customer.lastName,
      phone: customer.phone,
    });
  });

  it('returns the same forgot-password message for unknown phones', async () => {
    customers.findByPhone.mockResolvedValue(null);
    await expect(service.forgotPassword({ phone: '09120000000' })).resolves.toEqual({
      message: 'If this phone is registered, a reset code was sent',
    });
    expect(redisStore.has(passwordResetOtpKey('09120000000'))).toBe(false);
  });

  it('resets the password after a valid OTP and invalidates the code', async () => {
    customers.findByPhone.mockResolvedValue(customer);
    customers.updatePasswordHash.mockResolvedValue(undefined);

    await service.forgotPassword({ phone: customer.phone });
    const otp = readSimulatedPasswordResetOtp(customer.phone);
    expect(otp).toMatch(/^\d{6}$/);
    expect(redisStore.get(passwordResetOtpKey(customer.phone))).not.toBe(otp);

    await expect(service.resetPassword({ phone: customer.phone, otp: otp!, password: 'NewPassword123' })).resolves.toEqual({
      message: 'Password updated',
    });
    expect(customers.updatePasswordHash).toHaveBeenCalledOnce();
    const storedHash = customers.updatePasswordHash.mock.calls[0]?.[1] as string;
    expect(storedHash.startsWith('$argon2id$')).toBe(true);
    await expect(verify(storedHash, 'NewPassword123')).resolves.toBe(true);
    expect(redisStore.has(passwordResetOtpKey(customer.phone))).toBe(false);
    expect(redisStore.has(passwordResetAttemptsKey(customer.phone))).toBe(false);
  });

  it('rejects an invalid OTP', async () => {
    customers.findByPhone.mockResolvedValue(customer);
    await service.forgotPassword({ phone: customer.phone });
    await expect(service.resetPassword({ phone: customer.phone, otp: '000000', password: 'NewPassword123' })).rejects.toMatchObject({
      response: { message: 'Invalid or expired OTP' },
    });
    expect(customers.updatePasswordHash).not.toHaveBeenCalled();
  });

  it('rejects an expired OTP', async () => {
    customers.findByPhone.mockResolvedValue(customer);
    await service.forgotPassword({ phone: customer.phone });
    const otp = readSimulatedPasswordResetOtp(customer.phone)!;
    redisStore.delete(passwordResetOtpKey(customer.phone));
    await expect(service.resetPassword({ phone: customer.phone, otp, password: 'NewPassword123' })).rejects.toMatchObject({
      response: { message: 'Invalid or expired OTP' },
    });
  });

  it('rejects OTP reuse after a successful reset', async () => {
    customers.findByPhone.mockResolvedValue(customer);
    customers.updatePasswordHash.mockResolvedValue(undefined);
    await service.forgotPassword({ phone: customer.phone });
    const otp = readSimulatedPasswordResetOtp(customer.phone)!;
    await service.resetPassword({ phone: customer.phone, otp, password: 'NewPassword123' });
    await expect(service.resetPassword({ phone: customer.phone, otp, password: 'AnotherPassword123' })).rejects.toMatchObject({
      response: { message: 'Invalid or expired OTP' },
    });
  });

  it('still simulates a password-reset OTP when NODE_ENV is production', async () => {
    config.getOrThrow.mockImplementation((key: string): string => {
      if (key === 'jwt.secret') return 'unit-test-jwt-secret-value-32chars';
      if (key === 'nodeEnv') return 'production';
      throw new Error(`Unexpected config ${key}`);
    });
    customers.findByPhone.mockResolvedValue(customer);
    await service.forgotPassword({ phone: customer.phone });
    expect(readSimulatedPasswordResetOtp(customer.phone)).toMatch(/^\d{6}$/);
  });

  it('fails closed when Redis cannot read the token version', async () => {
    redis.client.get.mockRejectedValueOnce(new Error('redis down'));
    await expect(service.readTokenVersion(customer.id)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('does not report a successful password reset when session invalidation fails', async () => {
    customers.findByPhone.mockResolvedValue(customer);
    customers.updatePasswordHash.mockResolvedValue(undefined);
    await service.forgotPassword({ phone: customer.phone });
    const otp = readSimulatedPasswordResetOtp(customer.phone)!;
    redis.client.incr.mockRejectedValue(new Error('redis down'));
    await expect(service.resetPassword({ phone: customer.phone, otp, password: 'NewPassword123' })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(customers.updatePasswordHash).toHaveBeenCalledOnce();
  });
});
