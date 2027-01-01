import { EventEmitter } from 'node:events';
import type { ChannelModel, Message } from 'amqplib';
import type { ConfigService } from '@nestjs/config';
import { RabbitmqProducer } from './rabbitmq.producer.js';
import type { RabbitmqService } from './rabbitmq.service.js';

describe('RabbitmqProducer', () => {
  let setup: (connection: ChannelModel) => Promise<void>;
  let ready: boolean;
  let confirmError: Error | null;
  let confirmDelayMs: number;
  let writeOk: boolean;
  let channel: EventEmitter & {
    publish: ReturnType<typeof vi.fn>;
    assertExchange: ReturnType<typeof vi.fn>;
    assertQueue: ReturnType<typeof vi.fn>;
    bindQueue: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
  };
  let connection: { createConfirmChannel: () => Promise<unknown>; close: ReturnType<typeof vi.fn> };
  let producer: RabbitmqProducer;

  const config = {
    getOrThrow: (key: string) => {
      if (key === 'outbox.publishConfirmTimeoutMs') return 200;
      if (key === 'payment.retryDelayMs') return 10_000;
      if (key === 'fulfillment.transportRetryDelayMs') return 10_000;
      return undefined;
    },
  } as unknown as ConfigService;

  beforeEach(() => {
    ready = true;
    confirmError = null;
    confirmDelayMs = 0;
    writeOk = true;
    channel = Object.assign(new EventEmitter(), {
      publish: vi.fn((_e, _k, _c, _o, callback: (error: Error | null) => void) => {
        setTimeout(() => callback(confirmError), confirmDelayMs);
        return writeOk;
      }),
      assertExchange: vi.fn().mockResolvedValue({}),
      assertQueue: vi.fn().mockResolvedValue({}),
      bindQueue: vi.fn().mockResolvedValue({}),
      close: vi.fn().mockResolvedValue(undefined),
      off: vi.fn(),
    });
    connection = { createConfirmChannel: async () => channel, close: vi.fn().mockResolvedValue(undefined) };
    producer = new RabbitmqProducer(
      {
        onConnect: (handler: typeof setup) => (setup = handler),
        isReady: () => ready,
      } as unknown as RabbitmqService,
      config,
    );
  });

  it('rejects before the channel exists', async () => {
    await expect(producer.publish('', 'q', {})).rejects.toThrow(/not available/);
  });

  it('declares durable topology and publishes persistent JSON after confirmation', async () => {
    await setup(connection as unknown as ChannelModel);
    await producer.publish('ex', 'key', { a: 1 }, { messageId: '1' });
    expect(channel.assertExchange).toHaveBeenCalledWith('orderflow.events', 'topic', { durable: true });
    expect(channel.assertQueue).toHaveBeenCalledWith('orderflow.payment', {
      durable: true,
      arguments: { 'x-queue-type': 'quorum' },
    });
    expect(channel.bindQueue).toHaveBeenCalledWith('orderflow.payment', 'orderflow.events', 'payment.requested');
    expect(channel.assertQueue).toHaveBeenCalledWith(
      'orderflow.payment.retry',
      expect.objectContaining({ durable: true }),
    );
    expect(channel.bindQueue).toHaveBeenCalledWith(
      'orderflow.fulfillment.digital',
      'orderflow.events',
      'fulfillment.digital.requested',
    );
    const [exchange, key, content, options] = channel.publish.mock.calls[0];
    expect([exchange, key, content.toString()]).toEqual(['ex', 'key', '{"a":1}']);
    expect(options).toMatchObject({ persistent: true, mandatory: true, messageId: '1', contentType: 'application/json' });
  });

  it('rejects when the broker nacks', async () => {
    await setup(connection as unknown as ChannelModel);
    confirmError = new Error('message nacked');
    await expect(producer.publish('', 'q', {})).rejects.toThrow('message nacked');
  });

  it('rejects a mandatory return even if the broker later confirms', async () => {
    await setup(connection as unknown as ChannelModel);
    channel.publish.mockImplementation((_e, _k, _c, options: { headers: Record<string, string> }, callback) => {
      const returned = {
        properties: { headers: { 'x-publish-attempt-id': options.headers['x-publish-attempt-id'] } },
      } as unknown as Message;
      channel.emit('return', returned);
      callback(null);
      return true;
    });
    await expect(producer.publish('ex', 'missing', { a: 1 })).rejects.toMatchObject({ errorCode: 'UNROUTABLE' });
  });

  it('times out when the broker never confirms', async () => {
    await setup(connection as unknown as ChannelModel);
    channel.publish.mockImplementation(() => true);
    await expect(producer.publish('ex', 'key', { a: 1 })).rejects.toMatchObject({ errorCode: 'TIMEOUT' });
  });

  it('ignores a late confirmation from a timed-out attempt', async () => {
    await setup(connection as unknown as ChannelModel);
    const callbacks: Array<(error: Error | null) => void> = [];
    channel.publish.mockImplementation((_e, _k, _c, _o, callback: (error: Error | null) => void) => {
      callbacks.push(callback);
      return true;
    });

    const first = producer.publish('ex', 'key', { n: 1 }, { messageId: 'same' });
    await expect(first).rejects.toMatchObject({ errorCode: 'TIMEOUT' });

    const second = producer.publish('ex', 'key', { n: 2 }, { messageId: 'same' });
    await vi.waitFor(() => expect(callbacks).toHaveLength(2));
    callbacks[0]?.(null);
    callbacks[1]?.(null);
    await expect(second).resolves.toBeUndefined();
  });

  it('waits for drain when publish reports backpressure', async () => {
    await setup(connection as unknown as ChannelModel);
    writeOk = false;
    const first = producer.publish('ex', 'key', { n: 1 });
    await vi.waitFor(() => expect(channel.publish).toHaveBeenCalledTimes(1));
    writeOk = true;
    const second = producer.publish('ex', 'key', { n: 2 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(channel.publish).toHaveBeenCalledTimes(1);
    channel.emit('drain');
    await first;
    await second;
    expect(channel.publish).toHaveBeenCalledTimes(2);
  });

  it('releases a waiting publisher when a backpressured channel closes', async () => {
    await setup(connection as unknown as ChannelModel);
    writeOk = false;
    const first = producer.publish('ex', 'key', { n: 1 });
    await vi.waitFor(() => expect(channel.publish).toHaveBeenCalledTimes(1));
    const waiting = producer.publish('ex', 'key', { n: 2 });
    channel.emit('close');
    await expect(waiting).rejects.toMatchObject({ errorCode: 'CLOSED' });
    await first;
  });

  it('publishes after replacing a backpressured channel without waiting for its drain', async () => {
    await setup(connection as unknown as ChannelModel);
    writeOk = false;
    const first = producer.publish('ex', 'key', { n: 1 });
    const oldChannel = channel;
    await vi.waitFor(() => expect(oldChannel.publish).toHaveBeenCalledTimes(1));
    const waiting = producer.publish('ex', 'key', { n: 2 });
    channel = Object.assign(new EventEmitter(), {
      publish: vi.fn((_e, _k, _c, _o, callback: (error: Error | null) => void) => {
        callback(null);
        return true;
      }),
      assertExchange: vi.fn().mockResolvedValue({}),
      assertQueue: vi.fn().mockResolvedValue({}),
      bindQueue: vi.fn().mockResolvedValue({}),
      close: vi.fn().mockResolvedValue(undefined),
      off: vi.fn(),
    });
    connection.createConfirmChannel = async () => channel;
    await setup(connection as unknown as ChannelModel);
    await expect(waiting).rejects.toMatchObject({ errorCode: 'CLOSED' });
    await first;
    await expect(producer.publish('ex', 'key', { n: 3 })).resolves.toBeUndefined();
    expect(channel.publish).toHaveBeenCalledTimes(1);
  });

  it('rejects in-flight publications when the channel closes', async () => {
    await setup(connection as unknown as ChannelModel);
    channel.publish.mockImplementation(() => true);
    const pending = producer.publish('ex', 'key', { a: 1 });
    await vi.waitFor(() => expect(channel.publish).toHaveBeenCalled());
    channel.emit('close');
    await expect(pending).rejects.toMatchObject({ errorCode: 'CLOSED' });
    expect(connection.close).toHaveBeenCalled();
    await expect(producer.publish('', 'q', {})).rejects.toThrow(/not available/);
  });

  it('triggers recovery when the channel closes', async () => {
    await setup(connection as unknown as ChannelModel);
    channel.emit('close');
    expect(connection.close).toHaveBeenCalled();
    await expect(producer.publish('', 'q', {})).rejects.toThrow(/not available/);
  });

  it('replaces the confirm channel on reconnect without treating replacement as a disconnect', async () => {
    await setup(connection as unknown as ChannelModel);
    const first = channel;
    channel = Object.assign(new EventEmitter(), {
      publish: vi.fn((_e, _k, _c, _o, callback: (error: Error | null) => void) => {
        setTimeout(() => callback(null), 0);
        return true;
      }),
      assertExchange: vi.fn().mockResolvedValue({}),
      assertQueue: vi.fn().mockResolvedValue({}),
      bindQueue: vi.fn().mockResolvedValue({}),
      close: vi.fn().mockResolvedValue(undefined),
      off: vi.fn(),
    });
    connection.createConfirmChannel = async () => channel;
    await setup(connection as unknown as ChannelModel);
    expect(first.close).toHaveBeenCalled();
    expect(connection.close).not.toHaveBeenCalled();
    await expect(producer.publish('ex', 'key', { a: 1 })).resolves.toBeUndefined();
  });
});
