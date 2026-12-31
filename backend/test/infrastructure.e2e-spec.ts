import { randomUUID } from 'node:crypto';
import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import configuration from '../src/config/configuration.js';
import { ENV_FILE, validateEnv } from '../src/config/env.validation.js';
import { RabbitmqConsumerHost } from '../src/infrastructure/rabbitmq/rabbitmq.consumer-host.js';
import { RabbitmqModule } from '../src/infrastructure/rabbitmq/rabbitmq.module.js';
import { RabbitmqProducer } from '../src/infrastructure/rabbitmq/rabbitmq.producer.js';
import { RedisModule } from '../src/infrastructure/redis/redis.module.js';
import { RedisService } from '../src/infrastructure/redis/redis.service.js';

const id = randomUUID();
const queue = `orderflow-e2e-${id}`;
const received: unknown[] = [];

@Injectable()
class TestConsumer implements OnModuleInit {
  constructor(private readonly host: RabbitmqConsumerHost) {}

  onModuleInit() {
    this.host.register({
      queue,
      queueOptions: { durable: false, exclusive: true, autoDelete: true },
      prefetch: 1,
      handler: async (message, channel) => {
        received.push(JSON.parse(message.content.toString()));
        channel.ack(message);
      },
    });
  }
}

describe('Infrastructure (e2e)', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: [ENV_FILE, '.env', '../.env'],
          load: [configuration],
          validate: validateEnv,
        }),
        RedisModule,
        RabbitmqModule,
      ],
      providers: [TestConsumer],
    })
      .setLogger({ log() {}, error() {}, warn() {} })
      .compile();
    await moduleRef.init();
  });

  afterAll(() => moduleRef?.close());

  it('delivers a confirmed message to a consumer', async () => {
    await moduleRef.get(RabbitmqProducer).publish('', queue, { hello: 'world' });
    await vi.waitFor(() => expect(received).toEqual([{ hello: 'world' }]), { timeout: 5000 });
  });

  it('grants a lock to one holder at a time', async () => {
    const redis = moduleRef.get(RedisService);
    const first = redis.createLock(id, 5000);
    const second = redis.createLock(id, 5000, { retryAttempts: 0 });
    const handle = await first.acquire();
    await expect(second.acquire()).rejects.toThrow();
    await expect(first.release(handle)).resolves.toBe(true);
  });

  it('enforces a rate limit', async () => {
    const redis = moduleRef.get(RedisService);
    await expect(redis.consumeRateLimit(id, 1, 1000)).resolves.toBe(true);
    await expect(redis.consumeRateLimit(id, 1, 1000)).resolves.toBe(false);
  });
});
