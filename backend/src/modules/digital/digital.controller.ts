import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { DigitalService } from './digital.service.js';
import { ListDigitalEntitlementsQueryDto } from './dto/list-digital-entitlements-query.dto.js';
import { ApiDigital, ApiGetDigitalEntitlement, ApiListDigitalEntitlements } from './digital.swagger.js';

@ApiDigital()
@Controller('digital-entitlements')
export class DigitalController {
  constructor(private readonly digitalService: DigitalService) {}

  @Get()
  @ApiListDigitalEntitlements()
  list(@Query() query: ListDigitalEntitlementsQueryDto) {
    return this.digitalService.list(query);
  }

  @Get(':id')
  @ApiGetDigitalEntitlement()
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.digitalService.getById(id);
  }
}
