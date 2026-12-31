import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { ChannelModel, ConsumeMessage } from 'amqplib';
import { RabbitmqConsumerHost, type ConsumerDefinition } from './rabbitmq.consumer-host.js';
import type { RabbitmqProducer } from './rabbitmq.producer.js';
import type { RabbitmqService } from './rabbitmq.service.js';

describe('RabbitmqConsumerHost', () => {
  const message = { content: Buffer.from('{}') } as ConsumeMessage;
  let setup: (connection: ChannelModel) => Promise<void>;
  let deliver: (message: ConsumeMessage | null) => void;
  let host: RabbitmqConsumerHost;
  let producerReady: boolean;

  const createChannel = () =>
    Object.assign(new EventEmitter(), {
      assertQueue: vi.fn().mockResolvedValue({}),
      prefetch: vi.fn().mockResolvedValue({}),
      consume: vi.fn(async (_queue: string, onMessage: typeof deliver) => {
        deliver = onMessage;
        return { consumerTag: 'tag' };
      }),
      cancel: vi.fn().mockResolvedValue({}),
      close: vi.fn().mockResolvedValue(undefined),
      ack: vi.fn(),
      nack: vi.fn(),
    });
  let channel: ReturnType<typeof createChannel>;
  const channels: Array<ReturnType<typeof createChannel>> = [];

  const start = async (definition: Partial<ConsumerDefinition> = {}) => {
    host.register({ queue: 'q', handler: async (msg, ch) => ch.ack(msg), ...definition });
    const connection = {
      createChannel: async () => {
        channel = createChannel();
        channels.push(channel);
        return channel;
      },
      close: vi.fn().mockResolvedValue(undefined),
    };
    await setup(connection as unknown as ChannelModel);
    return connection;
  };

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    producerReady = true;
    channels.length = 0;
    channel = createChannel();
    host = new RabbitmqConsumerHost(
      { onConnect: (handler: typeof setup) => (setup = handler) } as unknown as RabbitmqService,
      { isReady: () => producerReady } as unknown as RabbitmqProducer,
      { getOrThrow: () => 7 } as unknown as ConfigService,
    );
  });

  afterEach(() => vi.restoreAllMocks());

  it('consumes with manual ack and the default prefetch', async () => {
    await start();
    expect(channel.assertQueue).toHaveBeenCalledWith('q', { durable: true });
    expect(channel.prefetch).toHaveBeenCalledWith(7);
    expect(channel.consume).toHaveBeenCalledWith('q', expect.any(Function), { noAck: false });
    deliver(message);
    expect(channel.ack).toHaveBeenCalledWith(message);
  });

  it('does not register a consumer until the confirm publisher is ready', async () => {
    producerReady = false;
    host.register({ queue: 'q', handler: async (msg, ch) => ch.ack(msg) });
    const connection = {
      createChannel: async () => {
        channel = createChannel();
        channels.push(channel);
        return channel;
      },
      close: vi.fn().mockResolvedValue(undefined),
    };
    const starting = setup(connection as unknown as ChannelModel);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(channels).toHaveLength(0);
    producerReady = true;
    await starting;
    expect(channel.consume).toHaveBeenCalledTimes(1);
  });

  it('does not register a consumer when the confirm publisher stays unavailable', async () => {
    vi.useFakeTimers();
    producerReady = false;
    host.register({ queue: 'q', handler: async (msg, ch) => ch.ack(msg) });
    const connection = {
      createChannel: async () => {
        channel = createChannel();
        channels.push(channel);
        return channel;
      },
      close: vi.fn().mockResolvedValue(undefined),
    };
    const starting = setup(connection as unknown as ChannelModel);
    const failed = expect(starting).rejects.toThrow(/confirm publisher was not ready/);
    await vi.advanceTimersByTimeAsync(5_000);
    await failed;
    expect(channels).toHaveLength(0);
    vi.useRealTimers();
  });

  it('honours a per-consumer prefetch and replaces the consumer on reconnect', async () => {
    const topology = vi.fn().mockResolvedValue(undefined);
    const connection = await start({ prefetch: 3, setup: topology });
    const first = channel;
    await setup(connection as unknown as ChannelModel);
    expect(first.cancel).toHaveBeenCalledWith('tag');
    expect(channel.prefetch).toHaveBeenCalledWith(3);
    expect(topology).toHaveBeenCalledTimes(2);
    expect(channels).toHaveLength(2);
    expect(channel.consume).toHaveBeenCalledTimes(1);
  });

  it('requeues a failed transfer only after the bounded backoff', async () => {
    vi.useFakeTimers();
    const pending = host.requeueAfterFailedTransfer(channel as never, message, 10_000);
    expect(channel.nack).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(channel.nack).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(channel.nack).toHaveBeenCalledWith(message, false, true);
    expect(channel.ack).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('rejects the message when the handler throws', async () => {
    await start({ handler: () => Promise.reject(new Error('boom')) });
    deliver(message);
    await host.onModuleDestroy();
    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
  });

  it('waits for in-flight messages on shutdown', async () => {
    let finish!: () => void;
    await start({ handler: () => new Promise<void>((resolve) => (finish = resolve)) });
    deliver(message);
    let stopped = false;
    const stopping = host.onModuleDestroy().then(() => (stopped = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(channel.cancel).toHaveBeenCalledWith('tag');
    expect(stopped).toBe(false);
    finish();
    await stopping;
    expect(stopped).toBe(true);
  });

  it('triggers recovery when a channel closes unexpectedly', async () => {
    const connection = await start();
    channel.emit('close');
    expect(connection.close).toHaveBeenCalled();
  });

  it('refuses late registration', async () => {
    await start();
    expect(() => host.register({ queue: 'late', handler: async () => undefined })).toThrow(/before/);
  });

  it('refuses a second registration for the same queue', () => {
    host.register({ queue: 'q', handler: async () => undefined });
    expect(() => host.register({ queue: 'q', handler: async () => undefined })).toThrow(/already registered/);
  });
});
