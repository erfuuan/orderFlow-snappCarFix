import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { MONEY_UNIT_LABEL } from '../../common/money.js';
import { ProductListResponseDto, ProductResponseDto } from './dto/product-response.dto.js';

const physicalExample = {
  id: '22222222-2222-4222-8222-000000000007',
  name: 'فیلتر روغن',
  description: 'فیلتر روغن مناسب خودروهای سواری',
  type: 'PHYSICAL',
  price: '320000',
  subscriptionDurationDays: null,
  metadata: { sku: 'OIL-FILTER' },
  status: 'ACTIVE',
  inventory: { id: '33333333-3333-4333-8333-000000000001', availableQuantity: 25, reservedQuantity: 0 },
  availableQuantity: 25,
  createdAt: '2026-12-30T16:00:00.000Z',
  updatedAt: '2026-12-30T16:00:00.000Z',
};

export const ApiProducts = () =>
  applyDecorators(
    ApiTags('products'),
    ApiBearerAuth('bearer'),
    ApiUnauthorizedResponse({ description: 'Bearer authentication required' }),
  );

export const ApiCreateProduct = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Create a product',
      description: [
        `Prices are integer strings in ${MONEY_UNIT_LABEL}.`,
        'DIGITAL products reject subscriptionDurationDays and initialInventoryQuantity.',
        'SUBSCRIPTION products require a positive subscriptionDurationDays and reject initialInventoryQuantity.',
        'PHYSICAL products require initialInventoryQuantity and create Product plus Inventory in one transaction.',
      ].join(' '),
    }),
    ApiCreatedResponse({ description: 'Product created', type: ProductResponseDto, schema: { example: physicalExample } }),
    ApiBadRequestResponse({ description: 'Validation failed, including type-specific field rules or a negative price' }),
  );

export const ApiListProducts = () =>
  applyDecorators(
    ApiOperation({
      summary: 'List products',
      description: 'Supports pagination, name search, type filtering, and status filtering. Physical products include inventory quantities.',
    }),
    ApiOkResponse({
      description: 'Paginated products',
      type: ProductListResponseDto,
      schema: {
        example: {
          data: [physicalExample],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        },
      },
    }),
    ApiBadRequestResponse({ description: 'Invalid query parameters' }),
  );

export const ApiGetProduct = () =>
  applyDecorators(
    ApiOperation({ summary: 'Get a product by ID' }),
    ApiParam({ name: 'id', format: 'uuid' }),
    ApiOkResponse({ description: 'Product found', type: ProductResponseDto, schema: { example: physicalExample } }),
    ApiBadRequestResponse({ description: 'Invalid product ID' }),
    ApiNotFoundResponse({ description: 'Product not found' }),
  );

export const ApiUpdateProduct = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Update a product',
      description:
        'Updates mutable fields and status. Product type cannot change. Inventory quantities cannot be updated here. Price and duration changes do not rewrite existing order item snapshots.',
    }),
    ApiParam({ name: 'id', format: 'uuid' }),
    ApiOkResponse({ description: 'Product updated', type: ProductResponseDto, schema: { example: physicalExample } }),
    ApiBadRequestResponse({ description: 'Validation failed or an immutable field was supplied' }),
    ApiNotFoundResponse({ description: 'Product not found' }),
  );
