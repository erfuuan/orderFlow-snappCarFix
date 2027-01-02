import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { MONEY_PATTERN, MONEY_UNIT_LABEL } from '../../../common/money.js';
import { Prisma, ProductStatus, ProductType } from '../../../database/generated/client.js';

export class CreateProductDto {
  @ApiProperty({ example: 'فیلتر روغن', minLength: 2, maxLength: 255 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  name!: string;

  @ApiPropertyOptional({ type: String,  example: 'فیلتر روغن مناسب خودروهای سواری', nullable: true })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(4000)
  description?: string;

  @ApiProperty({ enum: ProductType, example: ProductType.PHYSICAL })
  @IsEnum(ProductType)
  type!: ProductType;

  @ApiProperty({
    example: '320000',
    description: `Non-negative integer string in ${MONEY_UNIT_LABEL}. Stored as PostgreSQL BIGINT.`,
  })
  @IsString()
  @Matches(MONEY_PATTERN, { message: 'price must be a non-negative integer string' })
  price!: string;

  @ApiPropertyOptional({ enum: ProductStatus, default: ProductStatus.ACTIVE })
  @IsOptional()
  @IsEnum(ProductStatus)
  status?: ProductStatus;

  @ApiPropertyOptional({ example: 30, description: 'Required for SUBSCRIPTION products. Rejected for other types.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  subscriptionDurationDays?: number;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  @IsOptional()
  @IsObject()
  metadata?: Prisma.InputJsonObject;

  @ApiPropertyOptional({
    example: 25,
    description: 'Required for PHYSICAL products. Creates the inventory row in the same transaction. Not stored on Product.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  initialInventoryQuantity?: number;
}
