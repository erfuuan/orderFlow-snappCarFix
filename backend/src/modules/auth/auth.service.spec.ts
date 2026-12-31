import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { argon2id, hash } from 'argon2';
import { AuthService } from './auth.service.js';
import type { CustomersService } from '../customers/customers.service.js';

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
  };
  const jwt = {
    signAsync: vi.fn().mockResolvedValue('signed-token'),
  };
  const service = new AuthService(customers as unknown as CustomersService, jwt as unknown as JwtService);

  beforeEach(async () => {
    vi.clearAllMocks();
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
    expect(jwt.signAsync).toHaveBeenCalledWith({ sub: customer.id });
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
});
