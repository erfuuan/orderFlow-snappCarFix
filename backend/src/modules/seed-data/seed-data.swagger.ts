import { applyDecorators } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';

export const ApiSeedData = () => applyDecorators(ApiTags('seed-data'));

export const ApiCreateSeedData = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Generate Persian automotive demo data',
      description:
        'Public endpoint that appends realistic demonstration customers, products, inventory and orders. Existing records are preserved. Payment and fulfillment follow the running workers. Concurrent generation is rejected. Dataset sizes are bounded.',
      security: [],
    }),
    ApiAcceptedResponse({
      description: 'Seed generation started',
      schema: {
        type: 'object',
        required: ['status', 'startedAt'],
        properties: {
          status: { type: 'string', enum: ['started'] },
          startedAt: { type: 'string', format: 'date-time' },
        },
        example: { status: 'started', startedAt: '2027-01-01T00:00:00.000Z' },
      },
    }),
    ApiBadRequestResponse({ description: 'Requested dataset size is outside the allowed bounds' }),
    ApiForbiddenResponse({ description: 'Destructive reset requires loopback and X-Confirm-Reset: true' }),
    ApiConflictResponse({ description: 'Seed data generation is already running' }),
    ApiTooManyRequestsResponse({ description: 'Seed data rate limit exceeded' }),
    ApiServiceUnavailableResponse({ description: 'Rate limiting is unavailable' }),
  );
