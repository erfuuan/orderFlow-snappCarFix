import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { paginated, paginationArgs, type PaginatedResult } from '../../common/pagination.js';
import { conflictFromUnique, isPrismaUniqueViolation, uniqueConstraintFields } from '../../common/prisma-errors.js';
import { normalizePhone } from '../../common/normalize.js';
import type { CreateCustomerDto } from './dto/create-customer.dto.js';
import type { ListCustomersQueryDto } from './dto/list-customers-query.dto.js';
import type { UpdateCustomerDto } from './dto/update-customer.dto.js';
import type { CustomerResponseDto } from './dto/customer-response.dto.js';

const CUSTOMER_SAFE_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  phone: true,
  createdAt: true,
  updatedAt: true,
} as const;

const CUSTOMER_IDENTITY_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  phone: true,
} as const;

type SafeCustomer = {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  createdAt: Date;
  updatedAt: Date;
};

@Injectable()
export class CustomersService {
  private readonly logger = new Logger(CustomersService.name);

  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateCustomerDto, passwordHash: string | null = null): Promise<CustomerResponseDto> {
    const started = Date.now();
    try {
      const customer = await this.prisma.customer.create({
        data: {
          firstName: dto.firstName,
          lastName: dto.lastName,
          phone: dto.phone ?? null,
          passwordHash,
        },
        select: CUSTOMER_SAFE_SELECT,
      });
      this.logger.log(`Customer created customerId=${customer.id} durationMs=${Date.now() - started}`);
      return this.toResponse(customer);
    } catch (error) {
      this.throwIfDuplicate(error);
      throw error;
    }
  }

  async list(query: ListCustomersQueryDto): Promise<PaginatedResult<CustomerResponseDto>> {
    const { skip, take, page, limit } = paginationArgs(query);
    const search = query.search?.trim();
    const where = search
      ? {
          OR: [
            { firstName: { contains: search, mode: 'insensitive' as const } },
            { lastName: { contains: search, mode: 'insensitive' as const } },
            { phone: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {};

    const [rows, total] = await Promise.all([
      this.prisma.customer.findMany({
        where,
        select: CUSTOMER_SAFE_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.customer.count({ where }),
    ]);

    return paginated(
      rows.map((row) => this.toResponse(row)),
      total,
      page,
      limit,
    );
  }

  async getById(id: string): Promise<CustomerResponseDto> {
    const customer = await this.prisma.customer.findUnique({ where: { id }, select: CUSTOMER_SAFE_SELECT });
    if (!customer) throw new NotFoundException('Customer not found');
    return this.toResponse(customer);
  }

  async update(id: string, dto: UpdateCustomerDto): Promise<CustomerResponseDto> {
    await this.getById(id);
    try {
      const customer = await this.prisma.customer.update({
        where: { id },
        data: {
          ...(dto.firstName !== undefined ? { firstName: dto.firstName } : {}),
          ...(dto.lastName !== undefined ? { lastName: dto.lastName } : {}),
          ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
        },
        select: CUSTOMER_SAFE_SELECT,
      });
      return this.toResponse(customer);
    } catch (error) {
      this.throwIfDuplicate(error);
      throw error;
    }
  }

  async findByPhone(phone: string) {
    const normalized = normalizePhone(phone);
    if (!normalized) return null;
    return this.prisma.customer.findUnique({
      where: { phone: normalized },
      select: { id: true, firstName: true, lastName: true, phone: true, passwordHash: true },
    });
  }

  async updatePasswordHash(id: string, passwordHash: string): Promise<void> {
    await this.prisma.customer.update({
      where: { id },
      data: { passwordHash },
    });
  }

  async findIdentityById(id: string) {
    return this.prisma.customer.findUnique({
      where: { id },
      select: CUSTOMER_IDENTITY_SELECT,
    });
  }

  private throwIfDuplicate(error: unknown): void {
    if (!isPrismaUniqueViolation(error)) return;
    const fields = uniqueConstraintFields(error).join(' ').toLowerCase();
    if (fields.includes('phone')) {
      throw new ConflictException('A customer with this phone already exists');
    }
    conflictFromUnique(error, 'Customer unique constraint violated');
  }

  private toResponse(customer: SafeCustomer): CustomerResponseDto {
    return {
      id: customer.id,
      firstName: customer.firstName,
      lastName: customer.lastName,
      phone: customer.phone,
      createdAt: customer.createdAt.toISOString(),
      updatedAt: customer.updatedAt.toISOString(),
    };
  }
}
