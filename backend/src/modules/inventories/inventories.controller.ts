import { Controller } from '@nestjs/common';
import { ApiInventories } from './inventories.swagger.js';

@ApiInventories()
@Controller('inventories')
export class InventoriesController {}
