import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Channel, ConsumeMessage } from 'amqplib';
import { handleConsumerDelivery } from '../../infrastructure/rabbitmq/consumer-delivery.js';
import {
  FULFILLMENT_DIGITAL_ROUTING_KEY,
  ORDERFLOW_EVENTS_EXCHANGE,
} from '../../infrastructure/outbox/outbox.constants.js';
import { ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE } from '../payments/payment.constants.js';
import { RabbitmqConsumerHost } from '../../infrastructure/rabbitmq/rabbitmq.consumer-host.js';
import { RabbitmqProducer } from '../../infrastructure/rabbitmq/rabbitmq.producer.js';
import { declareOrderflowTopology } from '../../infrastructure/rabbitmq/rabbitmq.topology.js';
import { readFulfillmentSettings, type FulfillmentSettings } from '../fulfillment/fulfillment.config.js';
import {
  FULFILLMENT_DIGITAL_DEAD_ROUTING_KEY,
  FULFILLMENT_DIGITAL_RETRY_ROUTING_KEY,
  FULFILLMENT_FAILURE_AT_HEADER,
  FULFILLMENT_FAILURE_CLASS_HEADER,
  FULFILLMENT_ORIGINAL_EXCHANGE_HEADER,
  FULFILLMENT_ORIGINAL_ROUTING_KEY_HEADER,
  FULFILLMENT_RETRY_COUNT_HEADER,
} from '../fulfillment/fulfillment.constants.js';
import {
  parseFulfillmentMessage,
  PermanentFulfillmentMessageError,
  readRetryCount,
  validateDigitalFulfillmentEnvelope,
} from '../fulfillment/fulfillment-message.js';
import { ORDERFLOW_DLX_EXCHANGE, ORDERFLOW_RETRY_EXCHANGE } from '../payments/payment.constants.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import { DigitalWorkerService } from './digital-worker.service.js';

@Injectable()
export class DigitalConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DigitalConsumer.name);
  private readonly settings: FulfillmentSettings;
  private stopping = false;

  constructor(
    private readonly consumerHost: RabbitmqConsumerHost,
    private readonly producer: RabbitmqProducer,
    private readonly worker: DigitalWorkerService,
    config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    this.settings = readFulfillmentSettings(config);
    this.consumerHost.register({
      queue: ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE,
      prefetch: this.settings.consumerPrefetch,
      queueOptions: { durable: true, arguments: { 'x-queue-type': 'quorum' } },
      setup: async (channel) => {
        await declareOrderflowTopology(
          channel,
          config.getOrThrow<number>('payment.retryDelayMs'),
          this.settings.transportRetryDelayMs,
        );
      },
      handler: (message, channel) => this.handleDelivery(message, channel),
    });
  }

  onModuleInit(): void {
    this.logger.log({
      msg: 'Digital consumer starting',
      context: DigitalConsumer.name,
      workerId: this.worker.workerId,
      prefetch: this.settings.consumerPrefetch,
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    this.worker.stopAcceptingWork();
    this.logger.log({
      msg: 'Digital consumer stopping',
      context: DigitalConsumer.name,
      workerId: this.worker.workerId,
    });
  }

  async handleDelivery(message: ConsumeMessage, channel: Channel): Promise<void> {
    await handleConsumerDelivery({
      message, channel, host: this.consumerHost, producer: this.producer, metrics: this.metrics,
      logger: this.logger, context: DigitalConsumer.name, workerId: this.worker.workerId, metricName: 'digital',
      stopping: this.stopping, acceptingWork: this.worker.isAcceptingWork(),
      parse: parseFulfillmentMessage, validate: validateDigitalFulfillmentEnvelope, readRetryCount,
      process: (envelope) => this.worker.processRequested(envelope),
      receivedFields: (envelope) => ({ orderId: envelope.payload.orderId, orderItemId: envelope.payload.orderItemId, productType: 'DIGITAL' }),
      retryHeader: FULFILLMENT_RETRY_COUNT_HEADER, retryMax: this.settings.transportMaxRetries,
      retryDelayMs: this.settings.transportRetryDelayMs,
      routes: {
        retryExchange: ORDERFLOW_RETRY_EXCHANGE, retryRoutingKey: FULFILLMENT_DIGITAL_RETRY_ROUTING_KEY,
        deadExchange: ORDERFLOW_DLX_EXCHANGE, deadRoutingKey: FULFILLMENT_DIGITAL_DEAD_ROUTING_KEY,
        originalExchange: ORDERFLOW_EVENTS_EXCHANGE, originalRoutingKey: FULFILLMENT_DIGITAL_ROUTING_KEY,
      },
      headers: {
        failureClass: FULFILLMENT_FAILURE_CLASS_HEADER, failureAt: FULFILLMENT_FAILURE_AT_HEADER,
        originalExchange: FULFILLMENT_ORIGINAL_EXCHANGE_HEADER, originalRoutingKey: FULFILLMENT_ORIGINAL_ROUTING_KEY_HEADER,
      },
      classify: (error) => error instanceof PermanentFulfillmentMessageError ? error.errorCode : 'PERMANENT_FAILURE',
      messages: {
        handlerFailed: 'Digital consumer handler failed',
        retryScheduled: 'Digital transport retry scheduled',
        retryFailed: 'Digital retry publication failed',
        deadLettered: 'Digital fulfillment message dead-lettered',
        deadFailed: 'Digital dead-letter publication failed',
      },
    });
  }
}
