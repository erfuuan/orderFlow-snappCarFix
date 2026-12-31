import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  SEED_DATA_DEFAULT_CUSTOMERS,
  SEED_DATA_DEFAULT_ORDERS,
  SEED_DATA_DEFAULT_PRODUCTS,
  SEED_DATA_MAX_CUSTOMERS,
  SEED_DATA_MAX_ORDERS,
  SEED_DATA_MAX_PRODUCTS,
  SEED_DATA_MIN_CUSTOMERS,
  SEED_DATA_MIN_ORDERS,
  SEED_DATA_MIN_PRODUCTS,
} from '../seed-data.constants.js';

export class CreateSeedDataDto {
  @ApiPropertyOptional({ example: SEED_DATA_DEFAULT_CUSTOMERS, minimum: SEED_DATA_MIN_CUSTOMERS, maximum: SEED_DATA_MAX_CUSTOMERS })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(SEED_DATA_MIN_CUSTOMERS)
  @Max(SEED_DATA_MAX_CUSTOMERS)
  customers?: number;

  @ApiPropertyOptional({ example: SEED_DATA_DEFAULT_CUSTOMERS, minimum: SEED_DATA_MIN_CUSTOMERS, maximum: SEED_DATA_MAX_CUSTOMERS, description: 'Alias for customers' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(SEED_DATA_MIN_CUSTOMERS) @Max(SEED_DATA_MAX_CUSTOMERS)
  customerCount?: number;

  @ApiPropertyOptional({ example: SEED_DATA_DEFAULT_PRODUCTS, minimum: SEED_DATA_MIN_PRODUCTS, maximum: SEED_DATA_MAX_PRODUCTS })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(SEED_DATA_MIN_PRODUCTS)
  @Max(SEED_DATA_MAX_PRODUCTS)
  products?: number;

  @ApiPropertyOptional({ example: SEED_DATA_DEFAULT_PRODUCTS, minimum: SEED_DATA_MIN_PRODUCTS, maximum: SEED_DATA_MAX_PRODUCTS, description: 'Alias for products' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(SEED_DATA_MIN_PRODUCTS) @Max(SEED_DATA_MAX_PRODUCTS)
  productCount?: number;

  @ApiPropertyOptional({ example: SEED_DATA_DEFAULT_ORDERS, minimum: SEED_DATA_MIN_ORDERS, maximum: SEED_DATA_MAX_ORDERS })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(SEED_DATA_MIN_ORDERS)
  @Max(SEED_DATA_MAX_ORDERS)
  orders?: number;

  @ApiPropertyOptional({ example: SEED_DATA_DEFAULT_ORDERS, minimum: SEED_DATA_MIN_ORDERS, maximum: SEED_DATA_MAX_ORDERS, description: 'Alias for orders' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(SEED_DATA_MIN_ORDERS) @Max(SEED_DATA_MAX_ORDERS)
  orderCount?: number;

  @ApiPropertyOptional({ example: false, default: false })
  @IsOptional() @Type(() => Boolean) @IsBoolean()
  clearExistingData?: boolean;
}
