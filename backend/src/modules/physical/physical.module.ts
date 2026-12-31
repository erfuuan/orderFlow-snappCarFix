import { Module } from '@nestjs/common';
import { isWorkerEnabled, Worker } from '../../common/app-mode.js';
import { FulfillmentModule } from '../fulfillment/fulfillment.module.js';
import { InventoriesModule } from '../inventories/inventories.module.js';
import { ShipmentsModule } from '../shipments/shipments.module.js';
import { OrderEventsModule } from '../order-events/order-events.module.js';
import { PhysicalConsumer } from './physical-consumer.js';
import { PhysicalService } from './physical.service.js';
import { PhysicalWorkerService } from './physical-worker.service.js';

@Module({
  imports: [FulfillmentModule, InventoriesModule, ShipmentsModule, OrderEventsModule],
  providers: [
    PhysicalService,
    PhysicalWorkerService,
    ...(isWorkerEnabled(Worker.PHYSICAL) ? [PhysicalConsumer] : []),
  ],
  exports: [PhysicalService, PhysicalWorkerService],
})
export class PhysicalModule {}
