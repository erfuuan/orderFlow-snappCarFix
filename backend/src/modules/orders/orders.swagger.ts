import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { MONEY_UNIT_LABEL } from '../../common/money.js';
import { CreateOrderDto, MAX_ITEM_QUANTITY, MAX_ORDER_ITEMS } from './dto/create-order.dto.js';
import {
  OrderCreatedResponseDto,
  OrderDetailResponseDto,
  OrderListResponseDto,
} from './dto/order-response.dto.js';

const createdExample = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  customerId: '11111111-1111-4111-8111-000000000001',
  status: 'PENDING',
  paymentStatus: 'PENDING',
  totalAmount: '1570000',
  createdAt: '2026-12-30T16:10:00.000Z',
};

const createOrderExample = {
  customerId: '11111111-1111-4111-8111-000000000001',
  items: [
    { productId: '22222222-2222-4222-8222-000000000001', quantity: 1 },
    { productId: '22222222-2222-4222-8222-000000000007', quantity: 2 },
  ],
};

export const ApiOrders = () => applyDecorators(ApiTags('orders'));

export const ApiCreateOrder = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Create an order',
      description: [
        'Creates a PENDING order, items, payment, ORDER_CREATED event, and PAYMENT_REQUESTED outbox row in one PostgreSQL transaction.',
        `Totals are calculated on the server from current product prices in ${MONEY_UNIT_LABEL}.`,
        'Monetary amounts are returned as integer strings. Client prices and totals are ignored.',
        'Requires the Idempotency-Key header. A matching replay returns HTTP 200 with the current order status. A reused key with a different body returns HTTP 409.',
        `An order may contain 1 to ${MAX_ORDER_ITEMS} items. Quantity is a positive integer up to ${MAX_ITEM_QUANTITY}.`,
        'DIGITAL and SUBSCRIPTION quantities must equal 1. PHYSICAL quantity may be greater than 1.',
        'Duplicate product IDs are rejected. Inventory is not reserved in this phase.',
        'The endpoint is rate limited per client address. HTTP 429 is returned when the limit is exceeded. If Redis is unavailable, rate limiting is skipped and order creation still proceeds.',
      ].join(' '),
    }),
    ApiHeader({
      name: 'Idempotency-Key',
      required: true,
      description: 'Non-empty key up to 255 characters. Unique per customer.',
      example: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
    }),
    ApiBody({
      type: CreateOrderDto,
      examples: {
        mixed: {
          summary: 'Mixed DIGITAL and PHYSICAL order',
          value: createOrderExample,
        },
      },
    }),
    ApiResponse({ status: 201, description: 'Order created', type: OrderCreatedResponseDto, schema: { example: createdExample } }),
    ApiOkResponse({
      description: 'Idempotent replay of an existing order. The current order and payment status may be returned.',
      type: OrderCreatedResponseDto,
      schema: { example: createdExample },
    }),
    ApiBadRequestResponse({
      description: 'Validation failed, missing Idempotency-Key, unexpected fields, duplicate products, inactive product, or invalid quantity',
    }),
    ApiNotFoundResponse({ description: 'Customer or product not found' }),
    ApiConflictResponse({ description: 'Idempotency-Key reused with a different request body' }),
    ApiTooManyRequestsResponse({ description: 'Order creation rate limit exceeded for this client address' }),
  );

export const ApiListOrders = () =>
  applyDecorators(
    ApiOperation({
      summary: 'List orders',
      description:
        'Supports pagination, customer, status, payment status, product type, created date range, and order ID search. Does not load event history.',
    }),
    ApiOkResponse({
      description: 'Paginated orders',
      type: OrderListResponseDto,
      schema: {
        example: {
          data: [
            {
              id: createdExample.id,
              customer: { id: createdExample.customerId, firstName: 'سارا', lastName: 'محمدی' },
              status: 'PENDING',
              paymentStatus: 'PENDING',
              totalAmount: '1570000',
              itemCount: 3,
              productTypes: ['DIGITAL', 'SUBSCRIPTION', 'PHYSICAL'],
              createdAt: createdExample.createdAt,
            },
          ],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        },
      },
    }),
    ApiBadRequestResponse({ description: 'Invalid query parameters' }),
  );

export const ApiGetOrder = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Get order details',
      description:
        'Returns customer, payment, items with product snapshots, fulfillment relations, and chronological events. Internal hashes and processing tokens are omitted. Fulfillment relations may be empty until workers run.',
    }),
    ApiParam({ name: 'id', format: 'uuid' }),
    ApiOkResponse({ description: 'Order details', type: OrderDetailResponseDto }),
    ApiBadRequestResponse({ description: 'Invalid order ID' }),
    ApiNotFoundResponse({ description: 'Order not found' }),
  );
