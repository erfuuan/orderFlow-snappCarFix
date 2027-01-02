import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationMetaDto } from '../../../common/pagination.js';
import { ProductType, SubscriptionStatus } from '../../../database/generated/client.js';

export class SubscriptionCustomerDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  firstName!: string;

  @ApiProperty()
  lastName!: string;
}

export class SubscriptionProductDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: ProductType })
  type!: ProductType;
}

export class SubscriptionListItemDto {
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

  @ApiProperty({ enum: SubscriptionStatus, description: 'Effective status based on expiresAt and cancellation' })
  status!: SubscriptionStatus;

  @ApiProperty()
  startsAt!: string;

  @ApiProperty()
  expiresAt!: string;

  @ApiProperty({ description: 'Remaining validity in milliseconds, using PostgreSQL time' })
  remainingValidityMs!: number;

  @ApiProperty()
  activationCount!: number;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class SubscriptionDetailDto extends SubscriptionListItemDto {
  @ApiProperty({ type: SubscriptionCustomerDto })
  customer!: SubscriptionCustomerDto;

  @ApiProperty({ type: SubscriptionProductDto })
  product!: SubscriptionProductDto;
}

export class SubscriptionListResponseDto {
  @ApiProperty({ type: [SubscriptionListItemDto] })
  data!: SubscriptionListItemDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}

export class SubscriptionActivationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  subscriptionId!: string;

  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ format: 'uuid' })
  orderItemId!: string;

  @ApiProperty()
  durationDays!: number;

  @ApiPropertyOptional({ type: String,  nullable: true })
  previousExpiresAt!: string | null;

  @ApiProperty()
  newExpiresAt!: string;

  @ApiProperty()
  createdAt!: string;
}

export class SubscriptionActivationListResponseDto {
  @ApiProperty({ type: [SubscriptionActivationDto] })
  data!: SubscriptionActivationDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}
