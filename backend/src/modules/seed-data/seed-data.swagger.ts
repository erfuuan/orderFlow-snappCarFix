import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { SeedDataResponseDto } from './dto/seed-data-response.dto.js';

export const ApiSeedData = () => applyDecorators(ApiTags('seed-data'));

export const ApiCreateSeedData = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Generate Persian automotive demo data',
      description:
        'Public endpoint that appends realistic demonstration customers, products, inventory and orders. Existing records are preserved. Payment and fulfillment follow the running workers. Concurrent generation is rejected. Dataset sizes are bounded.',
      security: [],
    }),
    ApiCreatedResponse({ description: 'Demo data generated', type: SeedDataResponseDto }),
    ApiBadRequestResponse({ description: 'Requested dataset size is outside the allowed bounds' }),
    ApiConflictResponse({ description: 'Seed data generation is already running' }),
    ApiTooManyRequestsResponse({ description: 'Seed data rate limit exceeded' }),
    ApiServiceUnavailableResponse({ description: 'Rate limiting is unavailable' }),
  );
