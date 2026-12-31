import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, ProductType, type Inventory, type Product } from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { parseMoney, serializeMoney } from '../../common/money.js';
import { paginated, paginationArgs, type PaginatedResult } from '../../common/pagination.js';
import type { CreateProductDto } from './dto/create-product.dto.js';
import type { ListProductsQueryDto } from './dto/list-products-query.dto.js';
import type { ProductResponseDto } from './dto/product-response.dto.js';
import type { UpdateProductDto } from './dto/update-product.dto.js';

type ProductWithInventory = Product & { inventory: Inventory | null };

function jsonObject(value: Prisma.JsonValue | null): Prisma.JsonObject | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value;
}

@Injectable()
export class ProductsService {
  private readonly logger = new Logger(ProductsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateProductDto): Promise<ProductResponseDto> {
    const started = Date.now();
    this.assertCreateRules(dto);
    const price = parseMoney(dto.price, 'price');

    const product = await this.prisma.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          name: dto.name,
          description: dto.description || null,
          type: dto.type,
          price,
          status: dto.status,
          subscriptionDurationDays: dto.type === ProductType.SUBSCRIPTION ? dto.subscriptionDurationDays : null,
          metadata: dto.metadata,
        },
      });

      if (dto.type === ProductType.PHYSICAL) {
        await tx.inventory.create({
          data: {
            productId: created.id,
            availableQuantity: dto.initialInventoryQuantity ?? 0,
            reservedQuantity: 0,
          },
        });
      }

      return tx.product.findUniqueOrThrow({
        where: { id: created.id },
        include: { inventory: true },
      });
    });

    this.logger.log(`Product created productId=${product.id} type=${product.type} durationMs=${Date.now() - started}`);
    return this.toResponse(product);
  }

  async list(query: ListProductsQueryDto): Promise<PaginatedResult<ProductResponseDto>> {
    const { skip, take, page, limit } = paginationArgs(query);
    const search = query.search?.trim();
    const where: Prisma.ProductWhereInput = {
      ...(query.type ? { type: query.type } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        include: { inventory: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.product.count({ where }),
    ]);

    return paginated(
      rows.map((row) => this.toResponse(row)),
      total,
      page,
      limit,
    );
  }

  async getById(id: string): Promise<ProductResponseDto> {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: { inventory: true },
    });
    if (!product) throw new NotFoundException('Product not found');
    return this.toResponse(product);
  }

  async update(id: string, dto: UpdateProductDto): Promise<ProductResponseDto> {
    const existing = await this.prisma.product.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Product not found');

    if (dto.subscriptionDurationDays !== undefined && existing.type !== ProductType.SUBSCRIPTION) {
      throw new BadRequestException('subscriptionDurationDays can only be updated for SUBSCRIPTION products');
    }

    const product = await this.prisma.product.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.description !== undefined ? { description: dto.description || null } : {}),
        ...(dto.price !== undefined ? { price: parseMoney(dto.price, 'price') } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.subscriptionDurationDays !== undefined ? { subscriptionDurationDays: dto.subscriptionDurationDays } : {}),
        ...(dto.metadata !== undefined
          ? { metadata: dto.metadata === null ? Prisma.JsonNull : dto.metadata }
          : {}),
      },
      include: { inventory: true },
    });

    return this.toResponse(product);
  }

  private assertCreateRules(dto: CreateProductDto): void {
    if (dto.type === ProductType.DIGITAL) {
      if (dto.subscriptionDurationDays !== undefined) {
        throw new BadRequestException('DIGITAL products cannot include subscriptionDurationDays');
      }
      if (dto.initialInventoryQuantity !== undefined) {
        throw new BadRequestException('DIGITAL products cannot include initialInventoryQuantity');
      }
      return;
    }

    if (dto.type === ProductType.SUBSCRIPTION) {
      if (dto.subscriptionDurationDays === undefined) {
        throw new BadRequestException('SUBSCRIPTION products require a positive subscriptionDurationDays');
      }
      if (dto.initialInventoryQuantity !== undefined) {
        throw new BadRequestException('SUBSCRIPTION products cannot include initialInventoryQuantity');
      }
      return;
    }

    if (dto.subscriptionDurationDays !== undefined) {
      throw new BadRequestException('PHYSICAL products cannot include subscriptionDurationDays');
    }
    if (dto.initialInventoryQuantity === undefined) {
      throw new BadRequestException('PHYSICAL products require a non-negative initialInventoryQuantity');
    }
  }

  private toResponse(product: ProductWithInventory): ProductResponseDto {
    const inventory = product.inventory
      ? {
          id: product.inventory.id,
          availableQuantity: product.inventory.availableQuantity,
          reservedQuantity: product.inventory.reservedQuantity,
        }
      : null;

    return {
      id: product.id,
      name: product.name,
      description: product.description,
      type: product.type,
      price: serializeMoney(product.price),
      subscriptionDurationDays: product.subscriptionDurationDays,
      metadata: jsonObject(product.metadata),
      status: product.status,
      inventory,
      availableQuantity: inventory?.availableQuantity ?? null,
      createdAt: product.createdAt.toISOString(),
      updatedAt: product.updatedAt.toISOString(),
    };
  }
}
