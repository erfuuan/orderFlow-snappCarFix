import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsEnum, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { MONEY_PATTERN, MONEY_UNIT_LABEL } from '../../../common/money.js';
import { Prisma, ProductStatus } from '../../../database/generated/client.js';

export class UpdateProductDto {
  @ApiPropertyOptional({ example: 'فیلتر روغن پراید' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({ type: String,  nullable: true })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @ApiPropertyOptional({
    example: '350000',
    description: `Non-negative integer string in ${MONEY_UNIT_LABEL}. Existing order items keep their snapshot price.`,
  })
  @IsOptional()
  @IsString()
  @Matches(MONEY_PATTERN, { message: 'price must be a non-negative integer string' })
  price?: string;

  @ApiPropertyOptional({ enum: ProductStatus })
  @IsOptional()
  @IsEnum(ProductStatus)
  status?: ProductStatus;

  @ApiPropertyOptional({
    example: 90,
    description: 'Allowed only for SUBSCRIPTION products. Previously purchased durations are not changed.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  subscriptionDurationDays?: number;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  @IsOptional()
  @IsObject()
  metadata?: Prisma.InputJsonObject | null;
}
