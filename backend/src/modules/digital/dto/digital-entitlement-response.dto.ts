import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationMetaDto } from '../../../common/pagination.js';
import { EntitlementStatus, ProductType } from '../../../database/generated/client.js';

export class DigitalEntitlementCustomerDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  firstName!: string;

  @ApiProperty()
  lastName!: string;
}

export class DigitalEntitlementProductDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: ProductType })
  type!: ProductType;
}

export class DigitalEntitlementListItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  customerId!: string;

  @ApiProperty()
  customerName!: string;

  @ApiProperty({ format: 'uuid' })
  productId!: string;

  @ApiProperty()
  productName!: string;

  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ format: 'uuid' })
  orderItemId!: string;

  @ApiProperty({ enum: EntitlementStatus })
  status!: EntitlementStatus;

  @ApiProperty()
  grantedAt!: string;

  @ApiPropertyOptional({ type: String,  nullable: true })
  revokedAt!: string | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class DigitalEntitlementDetailDto extends DigitalEntitlementListItemDto {
  @ApiProperty({ type: DigitalEntitlementCustomerDto })
  customer!: DigitalEntitlementCustomerDto;

  @ApiProperty({ type: DigitalEntitlementProductDto })
  product!: DigitalEntitlementProductDto;
}

export class DigitalEntitlementListResponseDto {
  @ApiProperty({ type: [DigitalEntitlementListItemDto] })
  data!: DigitalEntitlementListItemDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}
