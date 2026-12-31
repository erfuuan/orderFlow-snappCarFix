import { Module } from '@nestjs/common';
import { isWorkerEnabled, Worker } from '../../common/app-mode.js';
import { OutboxModule } from '../../infrastructure/outbox/outbox.module.js';
import { InventoriesModule } from '../inventories/inventories.module.js';
import { OrderEventsModule } from '../order-events/order-events.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { FulfillmentRecoveryService } from './fulfillment-recovery.service.js';
import { FulfillmentService } from './fulfillment.service.js';

@Module({
  imports: [OutboxModule, OrderEventsModule, OrdersModule, InventoriesModule],
  providers: [
    FulfillmentService,
    ...(isWorkerEnabled(Worker.RECOVERY) ? [FulfillmentRecoveryService] : []),
  ],
  exports: [FulfillmentService],
})
export class FulfillmentModule {}
