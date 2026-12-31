import { Injectable, Logger, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { argon2id, hash, verify } from 'argon2';
import { CustomersService } from '../customers/customers.service.js';
import type { AuthCustomerDto, AuthResponseDto } from './dto/auth-response.dto.js';
import type { LoginDto } from './dto/login.dto.js';
import type { SignupDto } from './dto/signup.dto.js';

const INVALID_CREDENTIALS = 'Invalid phone or password';

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private dummyPasswordHash = '';

  constructor(
    private readonly customers: CustomersService,
    private readonly jwt: JwtService,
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

    this.logger.log(`Customer logged in customerId=${customer.id}`);
    return this.toAuthResponse(customer);
  }

  async getCurrentCustomer(customerId: string): Promise<AuthCustomerDto> {
    const customer = await this.customers.findIdentityById(customerId);
    if (!customer) throw new UnauthorizedException('Authentication required');
    return customer;
  }

  private async toAuthResponse(customer: {
    id: string;
    firstName: string;
    lastName: string;
    phone: string | null;
  }): Promise<AuthResponseDto> {
    const accessToken = await this.jwt.signAsync({ sub: customer.id });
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
}
