import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ConfirmChannel, Message, Options } from 'amqplib';
import { describeError } from '../../common/describe-error.js';
import { monotonicSeconds } from '../observe/metrics/metrics.constants.js';
import { MetricsService } from '../observe/metrics/metrics.service.js';
import {
  ORDERFLOW_EVENTS_EXCHANGE,
  ORDERFLOW_PAYMENT_QUEUE,
  PAYMENT_REQUESTED_ROUTING_KEY,
} from '../outbox/outbox.constants.js';
import { RabbitmqPublishError } from './rabbitmq.errors.js';
import { RabbitmqService } from './rabbitmq.service.js';
import { declareOrderflowTopology } from './rabbitmq.topology.js';
import { injectTraceContextIntoHeaders } from '../observe/tracing/trace-context.js';
import { markSpanError, withSpan } from '../observe/tracing/tracing.service.js';
import { SpanKind } from '@opentelemetry/api';

const PUBLISH_ATTEMPT_HEADER = 'x-publish-attempt-id';

type PendingPublish = {
  attemptId: string;
  settled: boolean;
  returned: boolean;
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

function serializePayload(payload: unknown): Buffer {
  try {
    return Buffer.from(
      JSON.stringify(payload, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)),
    );
  } catch (error) {
    throw new RabbitmqPublishError(
      error instanceof Error ? error.message : 'Failed to serialize RabbitMQ payload',
      'SERIALIZATION_FAILED',
      false,
    );
  }
}

@Injectable()
export class RabbitmqProducer implements OnModuleDestroy {
  private readonly logger = new Logger(RabbitmqProducer.name);
  private channel?: ConfirmChannel;
  private stopping = false;
  private replacing = false;
  private drainWait?: { channel: ConfirmChannel; promise: Promise<void>; settle: () => void };
  private readonly pending = new Map<string, PendingPublish>();

  constructor(
    private readonly rabbitmq: RabbitmqService,
    private readonly config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    this.rabbitmq.onConnect(async (connection) => {
      this.replacing = true;
      try {
        const previous = this.channel;
        this.channel = undefined;
        this.clearDrainWait(previous);
        if (previous) await previous.close().catch(() => undefined);
        const channel = await connection.createConfirmChannel();
        await this.declareTopology(channel);
        this.attachChannel(channel, connection);
        this.channel = channel;
        this.logger.log({
          msg: 'RabbitMQ publisher topology initialized',
          context: RabbitmqProducer.name,
          exchange: ORDERFLOW_EVENTS_EXCHANGE,
          queue: ORDERFLOW_PAYMENT_QUEUE,
          routingKey: PAYMENT_REQUESTED_ROUTING_KEY,
        });
      } finally {
        this.replacing = false;
      }
    }, 'publisher');
  }

  isReady(): boolean {
    return this.channel !== undefined && this.rabbitmq.isReady();
  }

  /**
   * Publishes a persistent JSON message and resolves only after a positive confirm
   * and only if the mandatory message was not returned as unroutable.
   */
  async publish(exchange: string, routingKey: string, payload: unknown, options: Options.Publish = {}): Promise<void> {
    return this.publishContent(exchange, routingKey, serializePayload(payload), {
      contentType: 'application/json',
      ...options,
    });
  }

  /** Publishes original bytes, used when a malformed payload cannot be serialized as JSON. */
  async publishBuffer(
    exchange: string,
    routingKey: string,
    content: Buffer,
    options: Options.Publish = {},
  ): Promise<void> {
    return this.publishContent(exchange, routingKey, content, options);
  }

  private async publishContent(
    exchange: string,
    routingKey: string,
    content: Buffer,
    options: Options.Publish,
  ): Promise<void> {
    return withSpan(
      `rabbitmq.publish ${routingKey}`,
      async (span) => {
        span.setAttributes({
          'messaging.system': 'rabbitmq',
          'messaging.destination': exchange,
          'messaging.rabbitmq.routing_key': routingKey,
        });
        const started = monotonicSeconds();
        const channel = this.channel;
        if (!channel || !this.rabbitmq.isReady()) {
          this.metrics?.recordRabbitPublish('failure', Math.max(0, monotonicSeconds() - started));
          markSpanError(span);
          throw new RabbitmqPublishError('RabbitMQ producer is not available', 'UNAVAILABLE');
        }

        try {
          await this.waitForDrain(channel);
          if (this.channel !== channel || !this.rabbitmq.isReady()) {
            throw new RabbitmqPublishError('RabbitMQ producer is not available', 'UNAVAILABLE');
          }

          const attemptId = randomUUID();
          const timeoutMs = this.config.getOrThrow<number>('outbox.publishConfirmTimeoutMs');
          const headers = injectTraceContextIntoHeaders(options.headers);

          await new Promise<void>((resolve, reject) => {
            const pending: PendingPublish = {
              attemptId,
              settled: false,
              returned: false,
              resolve,
              reject,
              timer: setTimeout(() => {
                this.settle(attemptId, new RabbitmqPublishError('Timed out waiting for RabbitMQ confirm', 'TIMEOUT'));
              }, timeoutMs),
            };
            this.pending.set(attemptId, pending);

            let drainAlreadyFired = false;
            const onDrain = () => {
              drainAlreadyFired = true;
            };
            channel.once('drain', onDrain);
            try {
              const written = channel.publish(
                exchange,
                routingKey,
                content,
                {
                  persistent: true,
                  mandatory: true,
                  contentType: 'application/json',
                  timestamp: Math.floor(Date.now() / 1000),
                  ...options,
                  headers: {
                    ...headers,
                    [PUBLISH_ATTEMPT_HEADER]: attemptId,
                  },
                },
                (error: Error | null) => {
                  const current = this.pending.get(attemptId);
                  if (!current || current.settled) return;
                  if (error) {
                    this.settle(attemptId, new RabbitmqPublishError(error.message || 'message nacked', 'NACK'));
                    return;
                  }
                  // Returns are delivered before confirms, but a short turn of the event loop
                  // keeps a late return from being treated as a successful publication.
                  setImmediate(() => {
                    const latest = this.pending.get(attemptId);
                    if (!latest || latest.settled) return;
                    if (latest.returned) {
                      this.settle(
                        attemptId,
                        new RabbitmqPublishError('RabbitMQ returned an unroutable mandatory message', 'UNROUTABLE'),
                      );
                      return;
                    }
                    this.settle(attemptId);
                  });
                },
              );
              if (written) {
                channel.off('drain', onDrain);
              } else if (drainAlreadyFired) {
                channel.off('drain', onDrain);
              } else {
                channel.off('drain', onDrain);
                this.markBackpressured(channel);
              }
            } catch (error) {
              channel.off('drain', onDrain);
              this.settle(attemptId, new RabbitmqPublishError(describeError(error), 'CLOSED'));
            }
          });
          span.setAttribute('messaging.rabbitmq.confirm', 'confirmed');
          this.metrics?.recordRabbitPublish('confirmed', Math.max(0, monotonicSeconds() - started));
        } catch (error) {
          this.metrics?.recordRabbitPublish('failure', Math.max(0, monotonicSeconds() - started));
          markSpanError(span);
          throw error;
        }
      },
      { kind: SpanKind.PRODUCER },
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    this.clearDrainWait(this.channel);
    this.rejectAll(new RabbitmqPublishError('RabbitMQ producer is shutting down', 'CLOSED'));
    const channel = this.channel;
    this.channel = undefined;
    if (channel) {
      await channel.close().catch(() => undefined);
    }
  }

  private async declareTopology(channel: ConfirmChannel): Promise<void> {
    await declareOrderflowTopology(
      channel,
      this.config.getOrThrow<number>('payment.retryDelayMs'),
      this.config.getOrThrow<number>('fulfillment.transportRetryDelayMs'),
    );
  }

  private attachChannel(channel: ConfirmChannel, connection: { close: () => Promise<void> }): void {
    channel.on('return', (message: Message) => this.handleReturn(message));
    channel.on('drain', () => {
      this.clearDrainWait(channel);
    });
    channel.on('error', (error) => this.logger.error(`Producer channel error: ${describeError(error)}`));
    channel.on('close', () => {
      this.clearDrainWait(channel);
      if (this.channel === channel) {
        this.channel = undefined;
      }
      this.rejectAll(new RabbitmqPublishError('RabbitMQ producer channel closed', 'CLOSED'));
      if (!this.stopping && !this.replacing) {
        connection.close().catch(() => undefined);
      }
    });
  }

  private handleReturn(message: Message): void {
    const attemptId = message.properties.headers?.[PUBLISH_ATTEMPT_HEADER];
    if (typeof attemptId !== 'string') return;
    const pending = this.pending.get(attemptId);
    if (!pending || pending.settled) return;
    pending.returned = true;
  }

  private settle(attemptId: string, error?: Error): void {
    const pending = this.pending.get(attemptId);
    if (!pending || pending.settled) return;
    pending.settled = true;
    clearTimeout(pending.timer);
    this.pending.delete(attemptId);
    if (error) pending.reject(error);
    else pending.resolve();
  }

  private rejectAll(error: Error): void {
    for (const attemptId of this.pending.keys()) {
      this.settle(attemptId, error);
    }
  }

  private markBackpressured(channel: ConfirmChannel): void {
    if (this.drainWait?.channel === channel) return;
    let settle!: () => void;
    const promise = new Promise<void>((resolve) => { settle = resolve; });
    this.drainWait = { channel, promise, settle };
  }

  private clearDrainWait(channel?: ConfirmChannel): void {
    if (!channel || this.drainWait?.channel !== channel) return;
    const pending = this.drainWait;
    this.drainWait = undefined;
    pending.settle();
  }

  private async waitForDrain(channel: ConfirmChannel): Promise<void> {
    const drainWait = this.drainWait;
    if (!drainWait || drainWait.channel !== channel) return;
    const timeoutMs = this.config.getOrThrow<number>('outbox.publishConfirmTimeoutMs');
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        drainWait.promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new RabbitmqPublishError('Timed out waiting for RabbitMQ drain', 'DRAIN_TIMEOUT'));
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (this.channel !== channel) {
      throw new RabbitmqPublishError('RabbitMQ producer channel closed', 'CLOSED');
    }
  }
}
