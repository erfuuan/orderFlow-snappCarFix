import { applyDecorators } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  SubscriptionActivationListResponseDto,
  SubscriptionDetailDto,
  SubscriptionListResponseDto,
} from './dto/subscription-response.dto.js';

export const ApiSubscriptions = () =>
  applyDecorators(
    ApiTags('subscriptions'),
    ApiBearerAuth('bearer'),
    ApiUnauthorizedResponse({ description: 'Bearer authentication required' }),
  );

export const ApiListSubscriptions = () =>
  applyDecorators(
    ApiOperation({
      summary: 'List subscriptions',
      description:
        'Returns persisted subscriptions created by fulfillment. Status filtering uses effective status from expiresAt. Sorted by createdAt descending.',
    }),
    ApiOkResponse({ type: SubscriptionListResponseDto }),
  );

export const ApiGetSubscription = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Get a subscription',
      description: 'Returns one persisted subscription with customer, product, effective status and remaining validity.',
    }),
    ApiOkResponse({ type: SubscriptionDetailDto }),
    ApiNotFoundResponse({ description: 'Subscription not found' }),
  );

export const ApiListSubscriptionActivations = () =>
  applyDecorators(
    ApiOperation({
      summary: 'List subscription activations',
      description: 'Returns immutable activation history for one subscription, newest first.',
    }),
    ApiOkResponse({ type: SubscriptionActivationListResponseDto }),
    ApiNotFoundResponse({ description: 'Subscription not found' }),
  );
