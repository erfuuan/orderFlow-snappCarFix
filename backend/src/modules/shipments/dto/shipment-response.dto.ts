import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationMetaDto } from '../../../common/pagination.js';
import { ProductType, ShipmentStatus } from '../../../database/generated/client.js';

export class ShipmentProductDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: ProductType })
  type!: ProductType;
}

export class ShipmentListItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ format: 'uuid' })
  orderItemId!: string;

  @ApiProperty({ format: 'uuid' })
  productId!: string;

  @ApiProperty()
  productName!: string;

  @ApiPropertyOptional({ type: String,  nullable: true })
  trackingCode!: string | null;

  @ApiProperty({ enum: ShipmentStatus })
  status!: ShipmentStatus;

  @ApiPropertyOptional({ type: String,  nullable: true })
  failureReason!: string | null;

  @ApiPropertyOptional({ type: String,  nullable: true })
  shippedAt!: string | null;

  @ApiPropertyOptional({ type: String,  nullable: true })
  deliveredAt!: string | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class ShipmentDetailDto extends ShipmentListItemDto {
  @ApiProperty({ type: ShipmentProductDto })
  product!: ShipmentProductDto;
}

export class ShipmentListResponseDto {
  @ApiProperty({ type: [ShipmentListItemDto] })
  data!: ShipmentListItemDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}
