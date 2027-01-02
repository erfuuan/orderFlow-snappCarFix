import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationMetaDto } from '../../../common/pagination.js';
import { ProductType, ReservationStatus } from '../../../database/generated/client.js';

export class InventoryProductDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: ProductType })
  type!: ProductType;
}

export class InventoryReservationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  inventoryId!: string;

  @ApiProperty({ format: 'uuid' })
  orderItemId!: string;

  @ApiProperty()
  quantity!: number;

  @ApiProperty({ enum: ReservationStatus })
  status!: ReservationStatus;

  @ApiProperty()
  reservedAt!: string;

  @ApiPropertyOptional({ type: String,  nullable: true })
  confirmedAt!: string | null;

  @ApiPropertyOptional({ type: String,  nullable: true })
  releasedAt!: string | null;
}

export class InventoryListItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  productId!: string;

  @ApiProperty()
  productName!: string;

  @ApiProperty()
  availableQuantity!: number;

  @ApiProperty()
  reservedQuantity!: number;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class InventoryDetailDto extends InventoryListItemDto {
  @ApiProperty({ type: InventoryProductDto })
  product!: InventoryProductDto;

  @ApiProperty({ type: [InventoryReservationDto] })
  reservations!: InventoryReservationDto[];
}

export class InventoryListResponseDto {
  @ApiProperty({ type: [InventoryListItemDto] })
  data!: InventoryListItemDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}
