import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ListShipmentsQueryDto } from './dto/list-shipments-query.dto.js';
import { ShipmentsService } from './shipments.service.js';
import { ApiGetShipment, ApiListShipments, ApiShipments } from './shipments.swagger.js';

@ApiShipments()
@Controller('shipments')
export class ShipmentsController {
  constructor(private readonly shipmentsService: ShipmentsService) {}

  @Get()
  @ApiListShipments()
  list(@Query() query: ListShipmentsQueryDto) {
    return this.shipmentsService.list(query);
  }

  @Get(':id')
  @ApiGetShipment()
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.shipmentsService.getById(id);
  }
}
