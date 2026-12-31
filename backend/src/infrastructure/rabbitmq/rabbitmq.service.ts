import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect, type ChannelModel, type RecoveringChannelModel } from 'amqplib';
import { describeError } from '../../common/describe-error.js';
import { MetricsService } from '../observe/metrics/metrics.service.js';

type SetupHandler = (connection: ChannelModel) => Promise<void>;
export type RabbitmqSetupRole = 'publisher' | 'consumer';

const STARTUP_WAIT_MS = 5000;

@Injectable()
export class RabbitmqService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(RabbitmqService.name);
  private readonly publisherHandlers: SetupHandler[] = [];
  private readonly consumerHandlers: SetupHandler[] = [];
  private recovering?: RecoveringChannelModel;
  private connection?: ChannelModel;
  private blocked = false;

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  /**
   * Registers work that runs on every (re)connection.
   * Publisher handlers run before consumer handlers so topology and confirms exist first.
   */
  onConnect(handler: SetupHandler, role: RabbitmqSetupRole = 'consumer'): void {
    if (role === 'publisher') this.publisherHandlers.push(handler);
    else this.consumerHandlers.push(handler);
  }

  isReady(): boolean {
    return this.connection !== undefined && !this.blocked;
  }


  // Connect after every onModuleInit hook has had a chance to register setup handlers.
  async onApplicationBootstrap(): Promise<void> {
    const recovering = await connect(
      {
        protocol: 'amqp',
        hostname: this.config.getOrThrow<string>('rabbitmq.host'),
        port: this.config.getOrThrow<number>('rabbitmq.port'),
        username: this.config.getOrThrow<string>('rabbitmq.user'),
        password: this.config.getOrThrow<string>('rabbitmq.password'),
        vhost: this.config.getOrThrow<string>('rabbitmq.vhost'),
        heartbeat: 30,
      },
      {
        timeout: STARTUP_WAIT_MS,
        clientProperties: { connection_name: 'orderflow' },
        recovery: {
          initialDelay: 500,
          maxDelay: 30_000,
          factor: 2,
          jitter: 0.2,
          waitForConnect: false,
          setup: async (connection: ChannelModel) => {
            // Mark the connection usable before handlers run so the confirm publisher
            // can report ready while consumers are still waiting to register.
            this.connection = connection;
            this.blocked = false;
            for (const handler of this.publisherHandlers) {
              await handler(connection);
            }
            for (const handler of this.consumerHandlers) {
              await handler(connection);
            }
          },
        },
      },
    );
    this.recovering = recovering;

    recovering.on('connect', (connection) => {
      this.connection = connection;
      this.blocked = false;
      this.metrics?.setRabbitConnection(true);
      this.logger.log('Connected to RabbitMQ');
    });
    recovering.on('disconnect', (error) => {
      this.connection = undefined;
      this.metrics?.setRabbitConnection(false);
      this.logger.warn(`Disconnected from RabbitMQ: ${describeError(error)}`);
    });
    recovering.on('reconnect-scheduled', ({ attempt, delay, error }) => {
      this.logger.warn(`RabbitMQ reconnect attempt ${attempt} in ${delay} ms: ${describeError(error)}`);
    });
    recovering.on('error', (error) => this.logger.error(`RabbitMQ error: ${describeError(error)}`));
    recovering.on('blocked', (reason) => {
      this.blocked = true;
      this.logger.warn(`RabbitMQ blocked the connection: ${reason}`);
    });
    recovering.on('unblocked', () => {
      this.blocked = false;
      this.logger.log('RabbitMQ unblocked the connection');
    });

    // Give the first attempt a moment, then continue starting while recovery runs in the background.
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, STARTUP_WAIT_MS);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      recovering.once('connect', done);
      recovering.once('connect-failed', done);
    });
  }

  async onApplicationShutdown(): Promise<void> {
    this.connection = undefined;
    await this.recovering?.close();
    this.logger.log('Closed RabbitMQ connection');
  }
}
