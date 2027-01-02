import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CustomerListResponseDto, CustomerResponseDto } from './dto/customer-response.dto.js';

const customerExample = {
  id: '11111111-1111-4111-8111-000000000001',
  firstName: 'سارا',
  lastName: 'محمدی',
  phone: '09121234567',
  createdAt: '2026-12-30T16:00:00.000Z',
  updatedAt: '2026-12-30T16:00:00.000Z',
};

export const ApiCustomers = () =>
  applyDecorators(
    ApiTags('customers'),
    ApiBearerAuth('bearer'),
    ApiUnauthorizedResponse({ description: 'Bearer authentication required' }),
  );

export const ApiCreateCustomer = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Create a customer',
      description: 'Creates a customer. Phone numbers are normalized to digits.',
    }),
    ApiCreatedResponse({
      description: 'Customer created',
      type: CustomerResponseDto,
      schema: { example: customerExample },
    }),
    ApiBadRequestResponse({ description: 'Validation failed' }),
    ApiConflictResponse({ description: 'Email or phone is already registered' }),
  );

export const ApiListCustomers = () =>
  applyDecorators(
    ApiOperation({
      summary: 'List customers',
      description: 'Returns a paginated customer list. Default page size is 20 and the maximum is 100. Sorted by createdAt, then id.',
    }),
    ApiOkResponse({
      description: 'Paginated customers',
      type: CustomerListResponseDto,
      schema: {
        example: {
          data: [customerExample],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        },
      },
    }),
    ApiBadRequestResponse({ description: 'Invalid pagination or search parameters' }),
  );

export const ApiGetCustomer = () =>
  applyDecorators(
    ApiOperation({ summary: 'Get a customer by ID' }),
    ApiParam({ name: 'id', format: 'uuid' }),
    ApiOkResponse({ description: 'Customer found', type: CustomerResponseDto, schema: { example: customerExample } }),
    ApiBadRequestResponse({ description: 'Invalid customer ID' }),
    ApiNotFoundResponse({ description: 'Customer not found' }),
  );

export const ApiUpdateCustomer = () =>
  applyDecorators(
    ApiOperation({ summary: 'Update a customer' }),
    ApiParam({ name: 'id', format: 'uuid' }),
    ApiOkResponse({ description: 'Customer updated', type: CustomerResponseDto, schema: { example: customerExample } }),
    ApiBadRequestResponse({ description: 'Validation failed or invalid customer ID' }),
    ApiNotFoundResponse({ description: 'Customer not found' }),
    ApiConflictResponse({ description: 'Email or phone is already registered' }),
  );
