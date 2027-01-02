import { applyDecorators } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ShipmentDetailDto, ShipmentListResponseDto } from './dto/shipment-response.dto.js';

export const ApiShipments = () =>
  applyDecorators(
    ApiTags('shipments'),
    ApiBearerAuth('bearer'),
    ApiUnauthorizedResponse({ description: 'Bearer authentication required' }),
  );

export const ApiListShipments = () =>
  applyDecorators(
    ApiOperation({
      summary: 'List shipments',
      description: 'Returns shipments created by physical fulfillment. Sorted by createdAt descending.',
    }),
    ApiOkResponse({ type: ShipmentListResponseDto }),
  );

export const ApiGetShipment = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Get a shipment',
      description: 'Returns one persisted shipment with order and product identifiers. Password hashes are never included.',
    }),
    ApiOkResponse({ type: ShipmentDetailDto }),
    ApiNotFoundResponse({ description: 'Shipment not found' }),
  );
