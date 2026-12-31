import { Global, Module } from '@nestjs/common';
import { RabbitmqConsumerHost } from './rabbitmq.consumer-host.js';
import { RabbitmqProducer } from './rabbitmq.producer.js';
import { RabbitmqService } from './rabbitmq.service.js';

@Global()
@Module({
  providers: [RabbitmqService, RabbitmqProducer, RabbitmqConsumerHost],
  exports: [RabbitmqService, RabbitmqProducer, RabbitmqConsumerHost],
})
export class RabbitmqModule {}
