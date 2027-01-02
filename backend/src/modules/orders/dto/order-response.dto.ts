import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MONEY_UNIT_LABEL } from '../../../common/money.js';
import { PaginationMetaDto } from '../../../common/pagination.js';
import {
  EntitlementStatus,
  OrderEventType,
  OrderItemStatus,
  OrderStatus,
  PaymentStatus,
  ProductStatus,
  ProductType,
  ReservationStatus,
  ShipmentStatus,
  SubscriptionStatus,
} from '../../../database/generated/client.js';

export class OrderCreatedResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  customerId!: string;

  @ApiProperty({ enum: OrderStatus, example: OrderStatus.PENDING })
  status!: OrderStatus;

  @ApiProperty({ enum: PaymentStatus, example: PaymentStatus.PENDING })
  paymentStatus!: PaymentStatus;

  @ApiProperty({ example: '1570000', description: `Integer string in ${MONEY_UNIT_LABEL}` })
  totalAmount!: string;

  @ApiProperty()
  createdAt!: string;
}

export class OrderCustomerSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'سارا' })
  firstName!: string;

  @ApiProperty({ example: 'محمدی' })
  lastName!: string;
}

export class OrderListItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ type: OrderCustomerSummaryDto })
  customer!: OrderCustomerSummaryDto;

  @ApiProperty({ enum: OrderStatus })
  status!: OrderStatus;

  @ApiPropertyOptional({ enum: PaymentStatus, nullable: true })
  paymentStatus!: PaymentStatus | null;

  @ApiProperty({ example: '1570000' })
  totalAmount!: string;

  @ApiProperty({ example: 3 })
  itemCount!: number;

  @ApiProperty({ enum: ProductType, isArray: true })
  productTypes!: ProductType[];

  @ApiProperty()
  createdAt!: string;
}

export class OrderListResponseDto {
  @ApiProperty({ type: [OrderListItemDto] })
  data!: OrderListItemDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}

export class OrderCustomerDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  firstName!: string;

  @ApiProperty()
  lastName!: string;

  @ApiPropertyOptional({ type: String,  nullable: true })
  phone!: string | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class OrderPaymentDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ example: '1570000' })
  amount!: string;

  @ApiProperty({ enum: PaymentStatus })
  status!: PaymentStatus;

  @ApiProperty({ example: 'pay_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })
  reference!: string;

  @ApiProperty({ example: 0 })
  attempts!: number;

  @ApiProperty({ example: 0 })
  reconciliationAttempts!: number;

  @ApiPropertyOptional({ type: String,  nullable: true })
  failureReason!: string | null;

  @ApiPropertyOptional({ type: String,  nullable: true })
  paidAt!: string | null;

  @ApiPropertyOptional({ type: String,  nullable: true })
  nextRetryAt!: string | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class OrderProductSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: ProductType })
  type!: ProductType;

  @ApiProperty({ enum: ProductStatus })
  status!: ProductStatus;
}

export class OrderInventoryReservationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  inventoryId!: string;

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

export class OrderShipmentDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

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
}

export class OrderDigitalEntitlementDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: EntitlementStatus })
  status!: EntitlementStatus;

  @ApiProperty()
  grantedAt!: string;

  @ApiPropertyOptional({ type: String,  nullable: true })
  revokedAt!: string | null;
}

export class OrderSubscriptionActivationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  subscriptionId!: string;

  @ApiProperty()
  durationDays!: number;

  @ApiPropertyOptional({ type: String,  nullable: true })
  previousExpiresAt!: string | null;

  @ApiProperty()
  newExpiresAt!: string;

  @ApiPropertyOptional({ enum: SubscriptionStatus, nullable: true })
  subscriptionStatus!: SubscriptionStatus | null;

  @ApiProperty()
  createdAt!: string;
}

export class OrderItemDetailDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  productId!: string;

  @ApiProperty({ enum: ProductType })
  productType!: ProductType;

  @ApiProperty()
  quantity!: number;

  @ApiProperty({ example: '450000' })
  unitPrice!: string;

  @ApiProperty({ example: '450000' })
  totalAmount!: string;

  @ApiPropertyOptional({ type: Number,  nullable: true, description: 'Purchased subscription duration snapshot' })
  subscriptionDurationDays!: number | null;

  @ApiProperty({ enum: OrderItemStatus })
  status!: OrderItemStatus;

  @ApiProperty()
  attempts!: number;

  @ApiProperty()
  maxAttempts!: number;

  @ApiPropertyOptional({ type: String,  nullable: true })
  nextRetryAt!: string | null;

  @ApiPropertyOptional({ type: String,  nullable: true })
  failureReason!: string | null;

  @ApiPropertyOptional({ type: String,  nullable: true })
  completedAt!: string | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty({ type: OrderProductSummaryDto })
  product!: OrderProductSummaryDto;

  @ApiPropertyOptional({ type: OrderInventoryReservationDto, nullable: true })
  inventoryReservation!: OrderInventoryReservationDto | null;

  @ApiPropertyOptional({ type: OrderShipmentDto, nullable: true })
  shipment!: OrderShipmentDto | null;

  @ApiPropertyOptional({ type: OrderDigitalEntitlementDto, nullable: true })
  digitalEntitlement!: OrderDigitalEntitlementDto | null;

  @ApiPropertyOptional({ type: OrderSubscriptionActivationDto, nullable: true })
  subscriptionActivation!: OrderSubscriptionActivationDto | null;
}

export class OrderEventDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiPropertyOptional({ type: String,  format: 'uuid', nullable: true })
  orderItemId!: string | null;

  @ApiProperty({ enum: OrderEventType })
  eventType!: OrderEventType;

  @ApiPropertyOptional({ type: String,  nullable: true })
  previousStatus!: string | null;

  @ApiPropertyOptional({ type: String,  nullable: true })
  newStatus!: string | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  metadata!: Record<string, unknown> | null;

  @ApiProperty()
  createdAt!: string;
}

export class OrderDetailResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  customerId!: string;

  @ApiProperty({ enum: OrderStatus })
  status!: OrderStatus;

  @ApiProperty({ example: '1570000' })
  totalAmount!: string;

  @ApiPropertyOptional({ type: String,  nullable: true })
  failureReason!: string | null;

  @ApiPropertyOptional({ type: String,  nullable: true })
  completedAt!: string | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;

  @ApiProperty({ type: OrderCustomerDto })
  customer!: OrderCustomerDto;

  @ApiPropertyOptional({ type: OrderPaymentDto, nullable: true })
  payment!: OrderPaymentDto | null;

  @ApiProperty({ type: [OrderItemDetailDto] })
  items!: OrderItemDetailDto[];

  @ApiProperty({ type: [OrderEventDto] })
  events!: OrderEventDto[];
}
