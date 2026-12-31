import { applyDecorators } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

export const ApiShipments = () => applyDecorators(ApiTags('shipments'));
