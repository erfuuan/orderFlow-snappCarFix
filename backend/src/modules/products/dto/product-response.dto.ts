import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MONEY_UNIT_LABEL } from '../../../common/money.js';
import { PaginationMetaDto } from '../../../common/pagination.js';
import { Prisma, ProductStatus, ProductType } from '../../../database/generated/client.js';

export class ProductInventoryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 25 })
  availableQuantity!: number;

  @ApiProperty({ example: 0 })
  reservedQuantity!: number;
}

export class ProductResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'فیلتر روغن' })
  name!: string;

  @ApiPropertyOptional({ type: String,  nullable: true })
  description!: string | null;

  @ApiProperty({ enum: ProductType })
  type!: ProductType;

  @ApiProperty({ example: '320000', description: `Integer string in ${MONEY_UNIT_LABEL}` })
  price!: string;

  @ApiPropertyOptional({ type: Number,  nullable: true, example: 30 })
  subscriptionDurationDays!: number | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  metadata!: Prisma.JsonObject | null;

  @ApiProperty({ enum: ProductStatus })
  status!: ProductStatus;

  @ApiPropertyOptional({ type: ProductInventoryDto, nullable: true })
  inventory!: ProductInventoryDto | null;

  @ApiPropertyOptional({ type: Number,  nullable: true, example: 25, description: 'Convenience copy of inventory.availableQuantity for physical products' })
  availableQuantity!: number | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class ProductListResponseDto {
  @ApiProperty({ type: [ProductResponseDto] })
  data!: ProductResponseDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}
