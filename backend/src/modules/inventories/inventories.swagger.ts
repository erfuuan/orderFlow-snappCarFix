import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { InventoryDetailDto, InventoryListResponseDto } from './dto/inventory-response.dto.js';

export const ApiInventories = () =>
  applyDecorators(
    ApiTags('inventories'),
    ApiBearerAuth('bearer'),
    ApiUnauthorizedResponse({ description: 'Bearer authentication required' }),
  );

export const ApiListInventories = () =>
  applyDecorators(
    ApiOperation({
      summary: 'List inventories',
      description: 'Returns physical product inventory. Sorted by updatedAt descending.',
    }),
    ApiOkResponse({ type: InventoryListResponseDto }),
  );

export const ApiGetInventory = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Get an inventory record',
      description: 'Returns one inventory row with product identity and recent reservations.',
    }),
    ApiOkResponse({ type: InventoryDetailDto }),
    ApiNotFoundResponse({ description: 'Inventory not found' }),
  );

export const ApiRestockInventory = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Restock available inventory',
      description: 'Atomically increases available quantity. Reserved quantity is unchanged.',
    }),
    ApiOkResponse({ type: InventoryDetailDto }),
    ApiBadRequestResponse({ description: 'Quantity is invalid or would overflow' }),
    ApiNotFoundResponse({ description: 'Inventory not found' }),
  );
