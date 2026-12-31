import { Module } from '@nestjs/common';
import { isBackendEnabled } from '../../common/app-mode.js';
import { OutboxModule } from '../../infrastructure/outbox/outbox.module.js';
import { OrderEventsModule } from '../order-events/order-events.module.js';
import { OrderCancelService } from './order-cancel.service.js';
import { OrderFinalizationService } from './order-finalization.service.js';
import { OrderRetryService } from './order-retry.service.js';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';

@Module({
  imports: [OutboxModule, OrderEventsModule],
  controllers: isBackendEnabled() ? [OrdersController] : [],
  providers: [OrdersService, OrderFinalizationService, OrderRetryService, OrderCancelService],
  exports: [OrdersService, OrderFinalizationService, OrderRetryService, OrderCancelService],
})
export class OrdersModule {}
