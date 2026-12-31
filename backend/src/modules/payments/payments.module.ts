import { Module } from '@nestjs/common';
import { isBackendEnabled, isWorkerEnabled, Worker } from '../../common/app-mode.js';
import { OutboxModule } from '../../infrastructure/outbox/outbox.module.js';
import { OrderEventsModule } from '../order-events/order-events.module.js';
import { PaymentConsumer } from './payment-consumer.js';
import { PaymentProviderService } from './payment-provider.service.js';
import { PaymentRecoveryService } from './payment-recovery.service.js';
import { PaymentWorkerService } from './payment-worker.service.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

@Module({
  imports: [OutboxModule, OrderEventsModule],
  controllers: isBackendEnabled() ? [PaymentsController] : [],
  providers: [
    PaymentsService,
    PaymentProviderService,
    PaymentWorkerService,
    ...(isWorkerEnabled(Worker.PAYMENT) ? [PaymentConsumer] : []),
    ...(isWorkerEnabled(Worker.RECOVERY) ? [PaymentRecoveryService] : []),
  ],
  exports: [PaymentsService, PaymentWorkerService, PaymentProviderService],
})
export class PaymentsModule {}
