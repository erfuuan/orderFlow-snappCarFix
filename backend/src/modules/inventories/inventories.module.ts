import { Module } from '@nestjs/common';
import { isBackendEnabled } from '../../common/app-mode.js';
import { OrderEventsModule } from '../order-events/order-events.module.js';
import { InventoriesController } from './inventories.controller.js';
import { InventoriesService } from './inventories.service.js';

@Module({
  imports: [OrderEventsModule],
  controllers: isBackendEnabled() ? [InventoriesController] : [],
  providers: [InventoriesService],
  exports: [InventoriesService],
})
export class InventoriesModule {}
