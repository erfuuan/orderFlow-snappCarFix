import { applyDecorators } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  DigitalEntitlementDetailDto,
  DigitalEntitlementListResponseDto,
} from './dto/digital-entitlement-response.dto.js';

export const ApiDigital = () => applyDecorators(ApiTags('digital-entitlements'));

export const ApiListDigitalEntitlements = () =>
  applyDecorators(
    ApiOperation({
      summary: 'List digital entitlements',
      description: 'Returns persisted digital entitlements created by fulfillment. Sorted by grantedAt descending.',
    }),
    ApiOkResponse({ type: DigitalEntitlementListResponseDto }),
  );

export const ApiGetDigitalEntitlement = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Get a digital entitlement',
      description: 'Returns one persisted digital entitlement with customer, product and order identifiers.',
    }),
    ApiOkResponse({ type: DigitalEntitlementDetailDto }),
    ApiNotFoundResponse({ description: 'Digital entitlement not found' }),
  );
