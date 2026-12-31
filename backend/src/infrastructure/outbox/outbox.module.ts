import { Module } from '@nestjs/common';
import { isWorkerEnabled, Worker } from '../../common/app-mode.js';
import { RabbitmqModule } from '../rabbitmq/rabbitmq.module.js';
import { OutboxPublisherService } from './services/outbox-publisher.service.js';
import { OutboxService } from './services/outbox.service.js';

@Module({
  imports: [RabbitmqModule],
  providers: [OutboxService, ...(isWorkerEnabled(Worker.OUTBOX) ? [OutboxPublisherService] : [])],
  exports: [OutboxService],
})
export class OutboxModule {}
