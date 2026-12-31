import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { InventoriesService } from './inventories.service.js';
import { ListInventoriesQueryDto } from './dto/list-inventories-query.dto.js';
import { RestockInventoryDto } from './dto/restock-inventory.dto.js';
import { ApiGetInventory, ApiInventories, ApiListInventories, ApiRestockInventory } from './inventories.swagger.js';

@ApiInventories()
@Controller('inventories')
export class InventoriesController {
  constructor(private readonly inventoriesService: InventoriesService) {}

  @Get()
  @ApiListInventories()
  list(@Query() query: ListInventoriesQueryDto) {
    return this.inventoriesService.list(query);
  }

  @Get(':id')
  @ApiGetInventory()
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.inventoriesService.getById(id);
  }

  @Post(':id/restock')
  @ApiRestockInventory()
  restock(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RestockInventoryDto) {
    return this.inventoriesService.restock(id, dto.quantity);
  }
}
