import { Controller } from '@nestjs/common';
import { ApiShipments } from './shipments.swagger.js';

@ApiShipments()
@Controller('shipments')
export class ShipmentsController {}
