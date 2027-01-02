import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { MONEY_UNIT_LABEL } from '../../common/money.js';
import { DashboardOverviewResponseDto } from './dto/dashboard-overview-response.dto.js';

const overviewExample = {
  period: {
    from: '2026-12-23T20:30:00.000Z',
    to: '2026-12-30T20:30:00.000Z',
    timezone: 'Asia/Tehran',
  },
  summary: {
    totalRevenue: { value: '21950000000', previousValue: '20000000000', changePercentage: 9.75 },
    totalOrders: { value: 1387, previousValue: 1238, changePercentage: 12.04 },
    completedOrders: { value: 1240, previousValue: 1138, changePercentage: 8.96 },
    failedOrders: { value: 87, previousValue: 90, changePercentage: -3.33 },
  },
  orderTrend: [
    { date: '2026-12-24', total: 120, completed: 105, failed: 8 },
    { date: '2026-12-25', total: 145, completed: 130, failed: 10 },
  ],
  itemTypeDistribution: {
    totalItems: 1387,
    items: [
      { type: 'DIGITAL', count: 527, percentage: 38 },
      { type: 'SUBSCRIPTION', count: 375, percentage: 27.04 },
      { type: 'PHYSICAL', count: 485, percentage: 34.97 },
    ],
  },
  fulfillmentStats: [
    {
      type: 'DIGITAL',
      total: 268,
      completed: 263,
      failed: 2,
      pending: 1,
      processing: 2,
      retryPending: 0,
      cancelled: 0,
      completionRate: 98.13,
    },
  ],
  recentOrders: [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      customer: { id: '11111111-1111-4111-8111-000000000002', firstName: 'امیر', lastName: 'حسینی' },
      productTypes: ['DIGITAL', 'PHYSICAL'],
      itemCount: 2,
      totalAmount: '2580000',
      status: 'COMPLETED',
      paymentStatus: 'SUCCEEDED',
      createdAt: '2026-12-30T12:12:00.000Z',
    },
  ],
  generatedAt: '2026-12-30T12:30:00.000Z',
};

export const ApiDashboard = () =>
  applyDecorators(
    ApiTags('dashboard'),
    ApiBearerAuth('bearer'),
    ApiUnauthorizedResponse({ description: 'Bearer authentication required' }),
  );

export const ApiDashboardOverview = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Get dashboard overview statistics',
      description: [
        'Returns KPI cards, daily order-creation cohorts, item-type distribution, fulfillment progress, and the 10 most recent orders for one date range.',
        'Default range is the last 7 Asia/Tehran calendar days, including today. Supported period values are 7d, 30d and 90d.',
        'Custom ranges require both from and to. Date-only values are interpreted as Asia/Tehran midnights. Full ISO 8601 timestamps are used as exact instants.',
        'Ranges use inclusive start and exclusive end boundaries. from must be strictly earlier than to. Custom ranges cannot exceed 365 days.',
        'period cannot be combined with from or to. Timestamps are stored and queried in UTC and returned as ISO 8601 strings.',
        `totalRevenue sums Payment.amount where status is SUCCEEDED and paidAt is inside the selected range. Amounts are integer strings in ${MONEY_UNIT_LABEL}. Unpaid, pending, failed and timeout payments are excluded.`,
        'totalOrders counts orders created in the range. completedOrders and failedOrders count those same created orders whose current status is COMPLETED or FAILED. CANCELLED and PARTIALLY_FAILED are not included in failedOrders.',
        'Percentage change is ((current - previous) / previous) * 100 against the immediately preceding equivalent range, rounded to two decimals. Both zeros return 0. Previous 0 with a positive current value returns null. The backend does not assign positive or negative business meaning to the sign.',
        'orderTrend groups orders by Asia/Tehran creation date and reports current COMPLETED and FAILED outcomes. Missing days are filled with zeros. This is a creation-cohort chart, not a historical status-transition chart.',
        'itemTypeDistribution counts OrderItem records by the productType snapshot for orders created in the range. It does not use current Product.type, quantities, or distinct orders. All three types are always returned.',
        'fulfillmentStats counts actual OrderItem statuses for orders created in the range. completionRate is completed / total * 100 and is 0 when total is 0. Successful payment alone is not treated as completion.',
        'Responses may be served from Redis for 60 to 180 seconds. generatedAt indicates freshness. Redis failures fall back to PostgreSQL and do not make the dashboard unavailable.',
      ].join(' '),
    }),
    ApiQuery({ name: 'period', required: false, enum: ['7d', '30d', '90d'], description: 'Predefined range. Defaults to 7d.' }),
    ApiQuery({ name: 'from', required: false, description: 'Inclusive custom-range start. ISO 8601 date or timestamp.' }),
    ApiQuery({ name: 'to', required: false, description: 'Exclusive custom-range end. ISO 8601 date or timestamp.' }),
    ApiOkResponse({
      description: 'Dashboard overview calculated from PostgreSQL, possibly served from cache',
      type: DashboardOverviewResponseDto,
      schema: { example: overviewExample },
    }),
    ApiBadRequestResponse({
      description:
        'Invalid period, incomplete custom range, conflicting period and custom dates, from greater than or equal to to, range longer than 365 days, or invalid ISO 8601 values',
    }),
  );
