import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Channel, ConsumeMessage } from 'amqplib';
import { handleConsumerDelivery } from '../../infrastructure/rabbitmq/consumer-delivery.js';
import {
  ORDERFLOW_EVENTS_EXCHANGE,
  ORDERFLOW_PAYMENT_QUEUE,
  PAYMENT_REQUESTED_ROUTING_KEY,
} from '../../infrastructure/outbox/outbox.constants.js';
import { RabbitmqConsumerHost } from '../../infrastructure/rabbitmq/rabbitmq.consumer-host.js';
import { RabbitmqProducer } from '../../infrastructure/rabbitmq/rabbitmq.producer.js';
import { declareOrderflowTopology } from '../../infrastructure/rabbitmq/rabbitmq.topology.js';
import { readPaymentSettings, type PaymentSettings } from './payment.config.js';
import {
  ORDERFLOW_DLX_EXCHANGE,
  ORDERFLOW_RETRY_EXCHANGE,
  PAYMENT_DEAD_ROUTING_KEY,
  PAYMENT_FAILURE_AT_HEADER,
  PAYMENT_FAILURE_CLASS_HEADER,
  PAYMENT_ORIGINAL_EXCHANGE_HEADER,
  PAYMENT_ORIGINAL_ROUTING_KEY_HEADER,
  PAYMENT_RETRY_COUNT_HEADER,
  PAYMENT_RETRY_ROUTING_KEY,
} from './payment.constants.js';
import {
  parsePaymentMessage,
  PermanentPaymentMessageError,
  readRetryCount,
  validatePaymentEnvelope,
} from './payment-message.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import { PaymentWorkerService } from './payment-worker.service.js';

@Injectable()
export class PaymentConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentConsumer.name);
  private readonly settings: PaymentSettings;
  private readonly fulfillmentRetryDelayMs: number;
  private stopping = false;

  constructor(
    private readonly consumerHost: RabbitmqConsumerHost,
    private readonly producer: RabbitmqProducer,
    private readonly worker: PaymentWorkerService,
    config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    this.settings = readPaymentSettings(config);
    this.fulfillmentRetryDelayMs = config.getOrThrow<number>('fulfillment.transportRetryDelayMs');
    this.consumerHost.register({
      queue: ORDERFLOW_PAYMENT_QUEUE,
      prefetch: this.settings.consumerPrefetch,
      queueOptions: { durable: true, arguments: { 'x-queue-type': 'quorum' } },
      setup: async (channel) => {
        await declareOrderflowTopology(channel, this.settings.retryDelayMs, this.fulfillmentRetryDelayMs);
      },
      handler: (message, channel) => this.handleDelivery(message, channel),
    });
  }

  onModuleInit(): void {
    this.logger.log({
      msg: 'Payment consumer starting',
      context: PaymentConsumer.name,
      workerId: this.worker.workerId,
      prefetch: this.settings.consumerPrefetch,
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    this.worker.stopAcceptingWork();
    this.logger.log({
      msg: 'Payment consumer stopping',
      context: PaymentConsumer.name,
      workerId: this.worker.workerId,
    });
  }

  async handleDelivery(message: ConsumeMessage, channel: Channel): Promise<void> {
    await handleConsumerDelivery({
      message, channel, host: this.consumerHost, producer: this.producer, metrics: this.metrics,
      logger: this.logger, context: PaymentConsumer.name, workerId: this.worker.workerId, metricName: 'payment',
      stopping: this.stopping, acceptingWork: this.worker.isAcceptingWork(),
      parse: parsePaymentMessage, validate: validatePaymentEnvelope, readRetryCount,
      process: (envelope) => this.worker.processRequested(envelope),
      receivedFields: (envelope) => ({ orderId: envelope.payload.orderId, paymentId: envelope.payload.paymentId, eventType: envelope.eventType }),
      retryHeader: PAYMENT_RETRY_COUNT_HEADER, retryMax: this.settings.retryMaxAttempts,
      retryDelayMs: this.settings.retryDelayMs,
      routes: {
        retryExchange: ORDERFLOW_RETRY_EXCHANGE, retryRoutingKey: PAYMENT_RETRY_ROUTING_KEY,
        deadExchange: ORDERFLOW_DLX_EXCHANGE, deadRoutingKey: PAYMENT_DEAD_ROUTING_KEY,
        originalExchange: ORDERFLOW_EVENTS_EXCHANGE, originalRoutingKey: PAYMENT_REQUESTED_ROUTING_KEY,
      },
      headers: {
        failureClass: PAYMENT_FAILURE_CLASS_HEADER, failureAt: PAYMENT_FAILURE_AT_HEADER,
        originalExchange: PAYMENT_ORIGINAL_EXCHANGE_HEADER, originalRoutingKey: PAYMENT_ORIGINAL_ROUTING_KEY_HEADER,
      },
      classify: (error) => error instanceof PermanentPaymentMessageError ? error.errorCode : 'PERMANENT_FAILURE',
      messages: {
        handlerFailed: 'Payment consumer handler failed',
        retryScheduled: 'Payment retry scheduled',
        retryFailed: 'Payment retry publication failed',
        deadLettered: 'Payment message dead-lettered',
        deadFailed: 'Payment dead-letter publication failed',
      },
    });
  }
}
