import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';

export const INVENTORY_QUANTITY_MAX = 2_147_483_647;

export class RestockInventoryDto {
  @ApiProperty({ example: 10, minimum: 1, maximum: INVENTORY_QUANTITY_MAX })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(INVENTORY_QUANTITY_MAX)
  quantity!: number;
}
