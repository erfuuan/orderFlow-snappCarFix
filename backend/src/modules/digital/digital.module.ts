import { Module } from '@nestjs/common';
import { isBackendEnabled, isWorkerEnabled, Worker } from '../../common/app-mode.js';
import { FulfillmentModule } from '../fulfillment/fulfillment.module.js';
import { DigitalConsumer } from './digital-consumer.js';
import { DigitalController } from './digital.controller.js';
import { DigitalService } from './digital.service.js';
import { DigitalWorkerService } from './digital-worker.service.js';

@Module({
  imports: [FulfillmentModule],
  controllers: isBackendEnabled() ? [DigitalController] : [],
  providers: [
    DigitalService,
    DigitalWorkerService,
    ...(isWorkerEnabled(Worker.DIGITAL) ? [DigitalConsumer] : []),
  ],
  exports: [DigitalService, DigitalWorkerService],
})
export class DigitalModule {}
