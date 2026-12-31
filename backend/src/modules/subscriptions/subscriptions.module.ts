import { Module } from '@nestjs/common';
import { isBackendEnabled, isWorkerEnabled, Worker } from '../../common/app-mode.js';
import { FulfillmentModule } from '../fulfillment/fulfillment.module.js';
import { SubscriptionConsumer } from './subscription-consumer.js';
import { SubscriptionWorkerService } from './subscription-worker.service.js';
import { SubscriptionsController } from './subscriptions.controller.js';
import { SubscriptionsService } from './subscriptions.service.js';

@Module({
  imports: [FulfillmentModule],
  controllers: isBackendEnabled() ? [SubscriptionsController] : [],
  providers: [
    SubscriptionsService,
    SubscriptionWorkerService,
    ...(isWorkerEnabled(Worker.SUBSCRIPTION) ? [SubscriptionConsumer] : []),
  ],
  exports: [SubscriptionsService, SubscriptionWorkerService],
})
export class SubscriptionsModule {}
