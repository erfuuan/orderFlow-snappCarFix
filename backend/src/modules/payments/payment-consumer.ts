import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Channel, ConsumeMessage } from 'amqplib';
import { describeError } from '../../common/describe-error.js';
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
import { recordMessagingDisposition } from '../../infrastructure/observe/tracing/tracing.service.js';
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
    const retryCount = this.safeRetryCount(message);
    try {
      if (this.stopping || !this.worker.isAcceptingWork()) {
        channel.nack(message, false, true);
        this.metrics?.recordRabbitDisposition('payment', 'requeue');
        recordMessagingDisposition('requeue');
        return;
      }

      let parsed: unknown;
      try {
        parsed = parsePaymentMessage(message.content);
      } catch (error) {
        await this.deadLetter(message, channel, error, retryCount);
        return;
      }

      let envelope;
      try {
        envelope = validatePaymentEnvelope(parsed, {
          messageId: message.properties.messageId,
          correlationId: message.properties.correlationId,
        });
        readRetryCount(message.properties.headers, PAYMENT_RETRY_COUNT_HEADER);
      } catch (error) {
        await this.deadLetter(message, channel, error, retryCount);
        return;
      }

      this.logger.log({
        msg: 'Payment message received',
        context: PaymentConsumer.name,
        workerId: this.worker.workerId,
        messageId: envelope.messageId,
        correlationId: envelope.correlationId,
        orderId: envelope.payload.orderId,
        paymentId: envelope.payload.paymentId,
        eventType: envelope.eventType,
        retryCount,
      });

      const result = await this.worker.processRequested(envelope);
      if (result.action === 'ack') {
        channel.ack(message);
        this.metrics?.recordRabbitDisposition('payment', 'ack');
        recordMessagingDisposition('ack');
        return;
      }
      if (result.action === 'dlq') {
        await this.deadLetter(message, channel, result.reason, retryCount, result.errorCode);
        return;
      }
      await this.retryOrDeadLetter(message, channel, retryCount, result.reason);
    } catch (error) {
      this.logger.error({
        msg: 'Payment consumer handler failed',
        context: PaymentConsumer.name,
        workerId: this.worker.workerId,
        retryCount,
        errorCode: 'HANDLER_FAILED',
        err: describeError(error),
      });
      await this.retryOrDeadLetter(message, channel, retryCount, describeError(error)).catch(() => undefined);
    }
  }

  private safeRetryCount(message: ConsumeMessage): number {
    try {
      return readRetryCount(message.properties.headers, PAYMENT_RETRY_COUNT_HEADER);
    } catch {
      return 0;
    }
  }

  private async retryOrDeadLetter(
    message: ConsumeMessage,
    channel: Channel,
    retryCount: number,
    reason: string,
  ): Promise<void> {
    if (retryCount >= this.settings.retryMaxAttempts) {
      await this.deadLetter(message, channel, reason, retryCount, 'RETRY_EXHAUSTED');
      return;
    }
    try {
      await this.producer.publishBuffer(ORDERFLOW_RETRY_EXCHANGE, PAYMENT_RETRY_ROUTING_KEY, message.content, {
        persistent: true,
        mandatory: true,
        contentType: message.properties.contentType ?? 'application/json',
        messageId: message.properties.messageId,
        correlationId: message.properties.correlationId,
        type: message.properties.type,
        headers: {
          ...message.properties.headers,
          [PAYMENT_RETRY_COUNT_HEADER]: retryCount + 1,
        },
      });
      channel.ack(message);
      this.metrics?.recordRabbitDisposition('payment', 'retry');
      recordMessagingDisposition('retry');
      this.logger.warn({
        msg: 'Payment retry scheduled',
        context: PaymentConsumer.name,
        workerId: this.worker.workerId,
        messageId: message.properties.messageId,
        correlationId: message.properties.correlationId,
        retryCount: retryCount + 1,
        errorCode: 'RETRY_SCHEDULED',
      });
    } catch (error) {
      this.logger.error({
        msg: 'Payment retry publication failed',
        context: PaymentConsumer.name,
        workerId: this.worker.workerId,
        messageId: message.properties.messageId,
        errorCode: 'RETRY_PUBLISH_FAILED',
        err: describeError(error),
      });
      await this.consumerHost.requeueAfterFailedTransfer(channel, message, this.settings.retryDelayMs, 'payment');
    }
  }

  private async deadLetter(
    message: ConsumeMessage,
    channel: Channel,
    error: unknown,
    retryCount: number,
    errorCode?: string,
  ): Promise<void> {
    const classification =
      errorCode ?? (error instanceof PermanentPaymentMessageError ? error.errorCode : 'PERMANENT_FAILURE');
    const reason = error instanceof Error ? error.message : String(error);
    try {
      await this.producer.publishBuffer(ORDERFLOW_DLX_EXCHANGE, PAYMENT_DEAD_ROUTING_KEY, message.content, {
        persistent: true,
        mandatory: true,
        contentType: message.properties.contentType ?? 'application/octet-stream',
        messageId: message.properties.messageId,
        correlationId: message.properties.correlationId,
        type: message.properties.type,
        headers: {
          ...message.properties.headers,
          [PAYMENT_RETRY_COUNT_HEADER]: retryCount,
          [PAYMENT_FAILURE_CLASS_HEADER]: classification,
          [PAYMENT_FAILURE_AT_HEADER]: new Date().toISOString(),
          [PAYMENT_ORIGINAL_EXCHANGE_HEADER]: ORDERFLOW_EVENTS_EXCHANGE,
          [PAYMENT_ORIGINAL_ROUTING_KEY_HEADER]: PAYMENT_REQUESTED_ROUTING_KEY,
        },
      });
      channel.ack(message);
      this.metrics?.recordRabbitDisposition('payment', 'dlq');
      recordMessagingDisposition('dlq');
      this.logger.error({
        msg: 'Payment message dead-lettered',
        context: PaymentConsumer.name,
        workerId: this.worker.workerId,
        messageId: message.properties.messageId,
        correlationId: message.properties.correlationId,
        retryCount,
        errorCode: classification,
        err: reason,
      });
    } catch (publishError) {
      this.logger.error({
        msg: 'Payment dead-letter publication failed',
        context: PaymentConsumer.name,
        workerId: this.worker.workerId,
        messageId: message.properties.messageId,
        errorCode: 'DLQ_PUBLISH_FAILED',
        err: describeError(publishError),
      });
      await this.consumerHost.requeueAfterFailedTransfer(channel, message, this.settings.retryDelayMs, 'payment');
    }
  }
}
