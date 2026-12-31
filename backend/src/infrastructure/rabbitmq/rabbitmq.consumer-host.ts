import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Channel, ChannelModel, ConsumeMessage, Options } from 'amqplib';
import { describeError } from '../../common/describe-error.js';
import { RabbitmqProducer } from './rabbitmq.producer.js';
import { RabbitmqService } from './rabbitmq.service.js';

export type ConsumerDefinition = {
  queue: string;
  /** Declared as a durable queue unless overridden. */
  queueOptions?: Options.AssertQueue;
  /** Maximum unacknowledged messages. Defaults to RABBITMQ_PREFETCH. */
  prefetch?: number;
  /** Declares exchanges and bindings on every (re)connection. */
  setup?: (channel: Channel) => Promise<void>;
  /**
   * Must acknowledge or reject the message through `channel`.
   * A thrown error rejects the message without requeueing.
   */
  handler: (message: ConsumeMessage, channel: Channel) => Promise<void>;
};

type ActiveConsumer = { queue: string; channel: Channel; tag: string };

const PUBLISHER_READY_TIMEOUT_MS = 5000;
const PUBLISHER_READY_POLL_MS = 25;

@Injectable()
export class RabbitmqConsumerHost implements OnModuleDestroy {
  private readonly logger = new Logger(RabbitmqConsumerHost.name);
  private readonly definitions: ConsumerDefinition[] = [];
  private readonly active = new Map<string, ActiveConsumer>();
  private readonly inFlight = new Set<Promise<void>>();
  private started = false;
  private stopping = false;
  private replacing = false;

  constructor(
    rabbitmq: RabbitmqService,
    private readonly producer: RabbitmqProducer,
    private readonly config: ConfigService,
  ) {
    rabbitmq.onConnect(async (connection) => {
      this.started = true;
      await this.waitForPublisher();
      await this.replaceConsumers(connection);
    }, 'consumer');
  }

  /** Call from a constructor or `onModuleInit`, before the connection is opened. */
  register(definition: ConsumerDefinition): void {
    if (this.started) {
      throw new Error(`Consumer for "${definition.queue}" must be registered before the application bootstraps`);
    }
    this.definitions.push(definition);
  }

  /**
   * Leaves the original delivery unacked, waits a bounded delay, then requeues it.
   * The delay avoids a hot requeue loop when retry or DLQ publication fails.
   */
  async requeueAfterFailedTransfer(channel: Channel, message: ConsumeMessage, delayMs: number): Promise<void> {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, delayMs);
    });
    try {
      channel.nack(message, false, true);
    } catch {
      // The channel is closed; the broker redelivers the unsettled message.
    }
  }

  private async waitForPublisher(): Promise<void> {
    const deadline = Date.now() + PUBLISHER_READY_TIMEOUT_MS;
    while (!this.producer.isReady()) {
      if (this.stopping) return;
      if (Date.now() >= deadline) {
        throw new Error('RabbitMQ confirm publisher was not ready before consumer registration');
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, PUBLISHER_READY_POLL_MS);
      });
    }
  }

  private async replaceConsumers(connection: ChannelModel): Promise<void> {
    this.replacing = true;
    try {
      await Promise.allSettled(
        [...this.active.values()].map(async ({ channel, tag }) => {
          await channel.cancel(tag).catch(() => undefined);
          await channel.close().catch(() => undefined);
        }),
      );
      this.active.clear();
    } finally {
      this.replacing = false;
    }

    if (this.stopping) return;
    for (const definition of this.definitions) {
      await this.start(connection, definition);
    }
  }

  private async start(connection: ChannelModel, definition: ConsumerDefinition): Promise<void> {
    if (this.stopping) return;
    if (this.active.has(definition.queue)) {
      throw new Error(`Consumer for "${definition.queue}" is already registered`);
    }

    const { queue } = definition;
    const channel = await connection.createChannel();
    let consumer: ActiveConsumer | undefined;

    channel.on('error', (error) => this.logger.error(`Channel error for "${queue}": ${describeError(error)}`));
    channel.on('close', () => {
      if (consumer) this.active.delete(queue);
      if (!this.stopping && !this.replacing) {
        // Rebuild through connection recovery. Rejects harmlessly if already closing.
        connection.close().catch(() => undefined);
      }
    });

    await channel.assertQueue(queue, { durable: true, ...definition.queueOptions });
    await definition.setup?.(channel);
    await channel.prefetch(definition.prefetch ?? this.config.getOrThrow<number>('rabbitmq.prefetch'));

    const { consumerTag } = await channel.consume(
      queue,
      (message) => {
        if (!message) {
          this.logger.warn(`Broker cancelled consumer for "${queue}"`);
          channel.close().catch(() => undefined);
          return;
        }
        const delivery = this.deliver(definition, message, channel).finally(() => this.inFlight.delete(delivery));
        this.inFlight.add(delivery);
      },
      { noAck: false },
    );

    consumer = { queue, channel, tag: consumerTag };
    this.active.set(queue, consumer);
    this.logger.log(`Consuming from "${queue}"`);
  }

  private async deliver(definition: ConsumerDefinition, message: ConsumeMessage, channel: Channel): Promise<void> {
    try {
      await definition.handler(message, channel);
    } catch (error) {
      this.logger.error(`Handler failed for "${definition.queue}": ${describeError(error)}`);
      try {
        channel.nack(message, false, false);
      } catch {
        // The channel is closed or the message was already settled; the broker redelivers unsettled messages.
      }
    }
  }

  // Runs before connections close in onApplicationShutdown, so in-flight handlers can still use them.
  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    await Promise.allSettled([...this.active.values()].map(({ channel, tag }) => channel.cancel(tag)));
    const paymentTimeout =
      typeof this.config.get === 'function' ? this.config.get<number>('payment.shutdownTimeoutMs') : undefined;
    const fulfillmentTimeout =
      typeof this.config.get === 'function' ? this.config.get<number>('fulfillment.shutdownTimeoutMs') : undefined;
    const timeoutMs = Math.max(paymentTimeout ?? 30_000, fulfillmentTimeout ?? 30_000);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.allSettled(this.inFlight),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
