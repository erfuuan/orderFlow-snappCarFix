import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsUUID, Max, Min, ValidateNested } from 'class-validator';

export const MAX_ORDER_ITEMS = 20;
export const MAX_ITEM_QUANTITY = 99;
export const IDEMPOTENCY_KEY_MAX = 255;

export class CreateOrderItemDto {
  @ApiProperty({ format: 'uuid', example: '22222222-2222-4222-8222-000000000001' })
  @IsUUID()
  productId!: string;

  @ApiProperty({ example: 1, minimum: 1, maximum: MAX_ITEM_QUANTITY })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ITEM_QUANTITY)
  quantity!: number;
}

export class CreateOrderDto {
  @ApiProperty({ format: 'uuid', example: '11111111-1111-4111-8111-000000000001' })
  @IsUUID()
  customerId!: string;

  @ApiProperty({ type: [CreateOrderItemDto], minItems: 1, maxItems: MAX_ORDER_ITEMS })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ORDER_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => CreateOrderItemDto)
  items!: CreateOrderItemDto[];
}
