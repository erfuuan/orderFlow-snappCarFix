import type { Channel, ConsumeMessage } from 'amqplib';
import { Logger } from '@nestjs/common';
import { describeError } from '../../common/describe-error.js';
import { MetricsService } from '../observe/metrics/metrics.service.js';
import { recordMessagingDisposition } from '../observe/tracing/tracing.service.js';
import { RabbitmqConsumerHost } from './rabbitmq.consumer-host.js';
import { RabbitmqProducer } from './rabbitmq.producer.js';
import { safeRetryCount } from './retry-count.js';

type Result = { action: 'ack' } | { action: 'retry'; reason: string } | { action: 'dlq'; reason: string; errorCode: string };
type Envelope = { messageId: string; correlationId: string; payload: { orderId: string } };

export async function handleConsumerDelivery<T extends Envelope>(input: {
  message: ConsumeMessage;
  channel: Channel;
  host: RabbitmqConsumerHost;
  producer: RabbitmqProducer;
  metrics?: MetricsService;
  logger: Logger;
  context: string;
  workerId: string;
  metricName: string;
  stopping: boolean;
  acceptingWork: boolean;
  parse: (content: Buffer) => unknown;
  validate: (parsed: unknown, properties: { messageId: string | undefined; correlationId: string | undefined }) => T;
  readRetryCount: (headers: object | undefined, name: string) => number;
  process: (envelope: T) => Promise<Result>;
  receivedFields: (envelope: T) => Record<string, unknown>;
  retryHeader: string;
  retryMax: number;
  retryDelayMs: number;
  routes: {
    retryExchange: string;
    retryRoutingKey: string;
    deadExchange: string;
    deadRoutingKey: string;
    originalExchange: string;
    originalRoutingKey: string;
  };
  headers: {
    failureClass: string;
    failureAt: string;
    originalExchange: string;
    originalRoutingKey: string;
  };
  classify: (error: unknown) => string;
  messages: { handlerFailed: string; retryScheduled: string; retryFailed: string; deadLettered: string; deadFailed: string };
}): Promise<void> {
  const { message, channel } = input;
  const retryCount = safeRetryCount(message, input.retryHeader, input.readRetryCount);
  const disposition = (kind: 'ack' | 'retry' | 'dlq' | 'requeue') => {
    input.metrics?.recordRabbitDisposition(input.metricName, kind);
    recordMessagingDisposition(kind);
  };
  const transferFailed = () => input.host.requeueAfterFailedTransfer(channel, message, input.retryDelayMs, input.metricName);
  const deadLetter = async (error: unknown, errorCode?: string): Promise<void> => {
    const classification = errorCode ?? input.classify(error);
    const reason = error instanceof Error ? error.message : String(error);
    try {
      await input.producer.publishBuffer(input.routes.deadExchange, input.routes.deadRoutingKey, message.content, {
        persistent: true,
        mandatory: true,
        contentType: message.properties.contentType ?? 'application/octet-stream',
        messageId: message.properties.messageId,
        correlationId: message.properties.correlationId,
        type: message.properties.type,
        headers: {
          ...message.properties.headers,
          [input.retryHeader]: retryCount,
          [input.headers.failureClass]: classification,
          [input.headers.failureAt]: new Date().toISOString(),
          [input.headers.originalExchange]: input.routes.originalExchange,
          [input.headers.originalRoutingKey]: input.routes.originalRoutingKey,
        },
      });
      channel.ack(message);
      disposition('dlq');
      input.logger.error({ msg: input.messages.deadLettered, context: input.context, workerId: input.workerId,
        messageId: message.properties.messageId, correlationId: message.properties.correlationId,
        retryCount, errorCode: classification, err: reason });
    } catch (publishError) {
      input.logger.error({ msg: input.messages.deadFailed, context: input.context, workerId: input.workerId,
        messageId: message.properties.messageId, errorCode: 'DLQ_PUBLISH_FAILED', err: describeError(publishError) });
      await transferFailed();
    }
  };
  const retry = async (reason: string): Promise<void> => {
    if (retryCount >= input.retryMax) {
      await deadLetter(reason, 'RETRY_EXHAUSTED');
      return;
    }
    try {
      await input.producer.publishBuffer(input.routes.retryExchange, input.routes.retryRoutingKey, message.content, {
        persistent: true,
        mandatory: true,
        contentType: message.properties.contentType ?? 'application/json',
        messageId: message.properties.messageId,
        correlationId: message.properties.correlationId,
        type: message.properties.type,
        headers: { ...message.properties.headers, [input.retryHeader]: retryCount + 1 },
      });
      channel.ack(message);
      disposition('retry');
      input.logger.warn({ msg: input.messages.retryScheduled, context: input.context, workerId: input.workerId,
        messageId: message.properties.messageId, correlationId: message.properties.correlationId,
        retryCount: retryCount + 1, errorCode: 'RETRY_SCHEDULED' });
    } catch (error) {
      input.logger.error({ msg: input.messages.retryFailed, context: input.context, workerId: input.workerId,
        messageId: message.properties.messageId, errorCode: 'RETRY_PUBLISH_FAILED', err: describeError(error) });
      await transferFailed();
    }
  };
  try {
    if (input.stopping || !input.acceptingWork) {
      channel.nack(message, false, true);
      disposition('requeue');
      return;
    }
    let parsed: unknown;
    try {
      parsed = input.parse(message.content);
    } catch (error) {
      await deadLetter(error);
      return;
    }
    let envelope: T;
    try {
      envelope = input.validate(parsed, {
        messageId: message.properties.messageId,
        correlationId: message.properties.correlationId,
      });
      input.readRetryCount(message.properties.headers, input.retryHeader);
    } catch (error) {
      await deadLetter(error);
      return;
    }
    input.logger.log({ msg: input.metricName === 'payment' ? 'Payment message received' : 'Fulfillment message received',
      context: input.context, workerId: input.workerId, messageId: envelope.messageId,
      correlationId: envelope.correlationId, ...input.receivedFields(envelope), retryCount });
    const result = await input.process(envelope);
    if (result.action === 'ack') {
      channel.ack(message);
      disposition('ack');
    } else if (result.action === 'dlq') {
      await deadLetter(result.reason, result.errorCode);
    } else {
      await retry(result.reason);
    }
  } catch (error) {
    input.logger.error({ msg: input.messages.handlerFailed, context: input.context, workerId: input.workerId,
      retryCount, errorCode: 'HANDLER_FAILED', err: describeError(error) });
    await retry(describeError(error)).catch(() => undefined);
  }
}
