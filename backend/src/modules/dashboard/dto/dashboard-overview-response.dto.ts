import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MONEY_UNIT_LABEL } from '../../../common/money.js';
import { OrderStatus, PaymentStatus, ProductType } from '../../../database/generated/client.js';

export class DashboardPeriodDto {
  @ApiProperty({ example: '2026-12-23T20:30:00.000Z', description: 'Inclusive start as an ISO 8601 UTC timestamp' })
  from!: string;

  @ApiProperty({ example: '2026-12-30T20:30:00.000Z', description: 'Exclusive end as an ISO 8601 UTC timestamp' })
  to!: string;

  @ApiProperty({ example: 'Asia/Tehran' })
  timezone!: string;
}

export class DashboardMoneyMetricDto {
  @ApiProperty({ example: '21950000000', description: `Integer string in ${MONEY_UNIT_LABEL}` })
  value!: string;

  @ApiProperty({ example: '20000000000', description: `Integer string in ${MONEY_UNIT_LABEL}` })
  previousValue!: string;

  @ApiPropertyOptional({
    type: Number,
    example: 9.75,
    nullable: true,
    description: 'Percentage change versus the previous equivalent range. Null when previous is 0 and current is positive.',
  })
  changePercentage!: number | null;
}

export class DashboardCountMetricDto {
  @ApiProperty({ example: 1387 })
  value!: number;

  @ApiProperty({ example: 1238 })
  previousValue!: number;

  @ApiPropertyOptional({
    type: Number,
    example: 12.04,
    nullable: true,
    description: 'Mathematical percentage change. The backend does not assign business polarity.',
  })
  changePercentage!: number | null;
}

export class DashboardSummaryDto {
  @ApiProperty({ type: DashboardMoneyMetricDto })
  totalRevenue!: DashboardMoneyMetricDto;

  @ApiProperty({ type: DashboardCountMetricDto })
  totalOrders!: DashboardCountMetricDto;

  @ApiProperty({ type: DashboardCountMetricDto })
  completedOrders!: DashboardCountMetricDto;

  @ApiProperty({ type: DashboardCountMetricDto })
  failedOrders!: DashboardCountMetricDto;
}

export class DashboardOrderTrendPointDto {
  @ApiProperty({ example: '2026-12-24', description: 'Asia/Tehran calendar date of order creation' })
  date!: string;

  @ApiProperty({ example: 120 })
  total!: number;

  @ApiProperty({ example: 105 })
  completed!: number;

  @ApiProperty({ example: 8 })
  failed!: number;
}

export class DashboardItemTypeShareDto {
  @ApiProperty({ enum: ProductType, example: ProductType.DIGITAL })
  type!: ProductType;

  @ApiProperty({ example: 527 })
  count!: number;

  @ApiProperty({ example: 38 })
  percentage!: number;
}

export class DashboardItemTypeDistributionDto {
  @ApiProperty({ example: 1387, description: 'Count of order-item records, not quantities or distinct orders' })
  totalItems!: number;

  @ApiProperty({ type: [DashboardItemTypeShareDto] })
  items!: DashboardItemTypeShareDto[];
}

export class DashboardFulfillmentStatDto {
  @ApiProperty({ enum: ProductType, example: ProductType.DIGITAL })
  type!: ProductType;

  @ApiProperty({ example: 268 })
  total!: number;

  @ApiProperty({ example: 263 })
  completed!: number;

  @ApiProperty({ example: 2 })
  failed!: number;

  @ApiProperty({ example: 1 })
  pending!: number;

  @ApiProperty({ example: 2 })
  processing!: number;

  @ApiProperty({ example: 0 })
  retryPending!: number;

  @ApiProperty({ example: 0 })
  cancelled!: number;

  @ApiProperty({ example: 98.13, description: 'completed / total * 100, or 0 when total is 0' })
  completionRate!: number;
}

export class DashboardRecentOrderCustomerDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'امیر' })
  firstName!: string;

  @ApiProperty({ example: 'حسینی' })
  lastName!: string;
}

export class DashboardRecentOrderDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ type: DashboardRecentOrderCustomerDto })
  customer!: DashboardRecentOrderCustomerDto;

  @ApiProperty({ enum: ProductType, isArray: true, example: [ProductType.DIGITAL, ProductType.PHYSICAL] })
  productTypes!: ProductType[];

  @ApiProperty({ example: 2 })
  itemCount!: number;

  @ApiProperty({ example: '2580000', description: `Integer string in ${MONEY_UNIT_LABEL}` })
  totalAmount!: string;

  @ApiProperty({ enum: OrderStatus, example: OrderStatus.COMPLETED })
  status!: OrderStatus;

  @ApiPropertyOptional({ enum: PaymentStatus, nullable: true, example: PaymentStatus.SUCCEEDED })
  paymentStatus!: PaymentStatus | null;

  @ApiProperty({ example: '2026-12-30T12:12:00.000Z' })
  createdAt!: string;
}

export class DashboardOverviewResponseDto {
  @ApiProperty({ type: DashboardPeriodDto })
  period!: DashboardPeriodDto;

  @ApiProperty({ type: DashboardSummaryDto })
  summary!: DashboardSummaryDto;

  @ApiProperty({ type: [DashboardOrderTrendPointDto] })
  orderTrend!: DashboardOrderTrendPointDto[];

  @ApiProperty({ type: DashboardItemTypeDistributionDto })
  itemTypeDistribution!: DashboardItemTypeDistributionDto;

  @ApiProperty({ type: [DashboardFulfillmentStatDto] })
  fulfillmentStats!: DashboardFulfillmentStatDto[];

  @ApiProperty({ type: [DashboardRecentOrderDto] })
  recentOrders!: DashboardRecentOrderDto[];

  @ApiProperty({ example: '2026-12-30T12:30:00.000Z', description: 'UTC timestamp of when this payload was generated' })
  generatedAt!: string;
}
