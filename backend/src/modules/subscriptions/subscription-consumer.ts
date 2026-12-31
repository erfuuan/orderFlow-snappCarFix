import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Channel, ConsumeMessage } from 'amqplib';
import { describeError } from '../../common/describe-error.js';
import {
  FULFILLMENT_SUBSCRIPTION_ROUTING_KEY,
  ORDERFLOW_EVENTS_EXCHANGE,
} from '../../infrastructure/outbox/outbox.constants.js';
import { ORDERFLOW_FULFILLMENT_SUBSCRIPTION_QUEUE } from '../payments/payment.constants.js';
import { RabbitmqConsumerHost } from '../../infrastructure/rabbitmq/rabbitmq.consumer-host.js';
import { RabbitmqProducer } from '../../infrastructure/rabbitmq/rabbitmq.producer.js';
import { declareOrderflowTopology } from '../../infrastructure/rabbitmq/rabbitmq.topology.js';
import { readFulfillmentSettings, type FulfillmentSettings } from '../fulfillment/fulfillment.config.js';
import {
  FULFILLMENT_FAILURE_AT_HEADER,
  FULFILLMENT_FAILURE_CLASS_HEADER,
  FULFILLMENT_ORIGINAL_EXCHANGE_HEADER,
  FULFILLMENT_ORIGINAL_ROUTING_KEY_HEADER,
  FULFILLMENT_RETRY_COUNT_HEADER,
  FULFILLMENT_SUBSCRIPTION_DEAD_ROUTING_KEY,
  FULFILLMENT_SUBSCRIPTION_RETRY_ROUTING_KEY,
} from '../fulfillment/fulfillment.constants.js';
import {
  parseFulfillmentMessage,
  PermanentFulfillmentMessageError,
  readRetryCount,
  validateSubscriptionFulfillmentEnvelope,
} from '../fulfillment/fulfillment-message.js';
import { ORDERFLOW_DLX_EXCHANGE, ORDERFLOW_RETRY_EXCHANGE } from '../payments/payment.constants.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import { recordMessagingDisposition } from '../../infrastructure/observe/tracing/tracing.service.js';
import { SubscriptionWorkerService } from './subscription-worker.service.js';

@Injectable()
export class SubscriptionConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SubscriptionConsumer.name);
  private readonly settings: FulfillmentSettings;
  private stopping = false;

  constructor(
    private readonly consumerHost: RabbitmqConsumerHost,
    private readonly producer: RabbitmqProducer,
    private readonly worker: SubscriptionWorkerService,
    config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    this.settings = readFulfillmentSettings(config);
    this.consumerHost.register({
      queue: ORDERFLOW_FULFILLMENT_SUBSCRIPTION_QUEUE,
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
      msg: 'Subscription consumer starting',
      context: SubscriptionConsumer.name,
      workerId: this.worker.workerId,
      prefetch: this.settings.consumerPrefetch,
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    this.worker.stopAcceptingWork();
    this.logger.log({
      msg: 'Subscription consumer stopping',
      context: SubscriptionConsumer.name,
      workerId: this.worker.workerId,
    });
  }

  async handleDelivery(message: ConsumeMessage, channel: Channel): Promise<void> {
    const retryCount = this.safeRetryCount(message);
    try {
      if (this.stopping || !this.worker.isAcceptingWork()) {
        channel.nack(message, false, true);
        this.metrics?.recordRabbitDisposition('subscription', 'requeue');
        recordMessagingDisposition('requeue');
        return;
      }

      let parsed: unknown;
      try {
        parsed = parseFulfillmentMessage(message.content);
      } catch (error) {
        await this.deadLetter(message, channel, error, retryCount);
        return;
      }

      let envelope;
      try {
        envelope = validateSubscriptionFulfillmentEnvelope(parsed, {
          messageId: message.properties.messageId,
          correlationId: message.properties.correlationId,
        });
        readRetryCount(message.properties.headers, FULFILLMENT_RETRY_COUNT_HEADER);
      } catch (error) {
        await this.deadLetter(message, channel, error, retryCount);
        return;
      }

      this.logger.log({
        msg: 'Fulfillment message received',
        context: SubscriptionConsumer.name,
        workerId: this.worker.workerId,
        messageId: envelope.messageId,
        correlationId: envelope.correlationId,
        orderId: envelope.payload.orderId,
        orderItemId: envelope.payload.orderItemId,
        productType: 'SUBSCRIPTION',
        retryCount,
      });

      const result = await this.worker.processRequested(envelope);
      if (result.action === 'ack') {
        channel.ack(message);
        this.metrics?.recordRabbitDisposition('subscription', 'ack');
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
        msg: 'Subscription consumer handler failed',
        context: SubscriptionConsumer.name,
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
      return readRetryCount(message.properties.headers, FULFILLMENT_RETRY_COUNT_HEADER);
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
    if (retryCount >= this.settings.transportMaxRetries) {
      await this.deadLetter(message, channel, reason, retryCount, 'RETRY_EXHAUSTED');
      return;
    }
    try {
      await this.producer.publishBuffer(ORDERFLOW_RETRY_EXCHANGE, FULFILLMENT_SUBSCRIPTION_RETRY_ROUTING_KEY, message.content, {
        persistent: true,
        mandatory: true,
        contentType: message.properties.contentType ?? 'application/json',
        messageId: message.properties.messageId,
        correlationId: message.properties.correlationId,
        type: message.properties.type,
        headers: {
          ...message.properties.headers,
          [FULFILLMENT_RETRY_COUNT_HEADER]: retryCount + 1,
        },
      });
      channel.ack(message);
      this.metrics?.recordRabbitDisposition('subscription', 'retry');
      recordMessagingDisposition('retry');
      this.logger.warn({
        msg: 'Subscription transport retry scheduled',
        context: SubscriptionConsumer.name,
        workerId: this.worker.workerId,
        messageId: message.properties.messageId,
        correlationId: message.properties.correlationId,
        retryCount: retryCount + 1,
        errorCode: 'RETRY_SCHEDULED',
      });
    } catch (error) {
      this.logger.error({
        msg: 'Subscription retry publication failed',
        context: SubscriptionConsumer.name,
        workerId: this.worker.workerId,
        messageId: message.properties.messageId,
        errorCode: 'RETRY_PUBLISH_FAILED',
        err: describeError(error),
      });
      await this.consumerHost.requeueAfterFailedTransfer(channel, message, this.settings.transportRetryDelayMs, 'subscription');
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
      errorCode ?? (error instanceof PermanentFulfillmentMessageError ? error.errorCode : 'PERMANENT_FAILURE');
    const reason = error instanceof Error ? error.message : String(error);
    try {
      await this.producer.publishBuffer(ORDERFLOW_DLX_EXCHANGE, FULFILLMENT_SUBSCRIPTION_DEAD_ROUTING_KEY, message.content, {
        persistent: true,
        mandatory: true,
        contentType: message.properties.contentType ?? 'application/octet-stream',
        messageId: message.properties.messageId,
        correlationId: message.properties.correlationId,
        type: message.properties.type,
        headers: {
          ...message.properties.headers,
          [FULFILLMENT_RETRY_COUNT_HEADER]: retryCount,
          [FULFILLMENT_FAILURE_CLASS_HEADER]: classification,
          [FULFILLMENT_FAILURE_AT_HEADER]: new Date().toISOString(),
          [FULFILLMENT_ORIGINAL_EXCHANGE_HEADER]: ORDERFLOW_EVENTS_EXCHANGE,
          [FULFILLMENT_ORIGINAL_ROUTING_KEY_HEADER]: FULFILLMENT_SUBSCRIPTION_ROUTING_KEY,
        },
      });
      channel.ack(message);
      this.metrics?.recordRabbitDisposition('subscription', 'dlq');
      recordMessagingDisposition('dlq');
      this.logger.error({
        msg: 'Subscription fulfillment message dead-lettered',
        context: SubscriptionConsumer.name,
        workerId: this.worker.workerId,
        messageId: message.properties.messageId,
        correlationId: message.properties.correlationId,
        retryCount,
        errorCode: classification,
        err: reason,
      });
    } catch (publishError) {
      this.logger.error({
        msg: 'Subscription dead-letter publication failed',
        context: SubscriptionConsumer.name,
        workerId: this.worker.workerId,
        messageId: message.properties.messageId,
        errorCode: 'DLQ_PUBLISH_FAILED',
        err: describeError(publishError),
      });
      await this.consumerHost.requeueAfterFailedTransfer(channel, message, this.settings.transportRetryDelayMs, 'subscription');
    }
  }
}
