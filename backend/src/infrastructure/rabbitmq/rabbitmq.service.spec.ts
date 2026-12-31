import { EventEmitter } from 'node:events';
import type { ConfigService } from '@nestjs/config';
import { connect } from 'amqplib';
import { RabbitmqService } from './rabbitmq.service.js';

vi.mock('amqplib', () => ({
  connect: vi.fn(),
}));

describe('RabbitmqService', () => {
  const config = {
    getOrThrow: (key: string) => {
      const values: Record<string, string | number> = {
        'rabbitmq.host': 'localhost',
        'rabbitmq.port': 5672,
        'rabbitmq.user': 'user',
        'rabbitmq.password': 'secret',
        'rabbitmq.vhost': '/',
      };
      return values[key];
    },
  } as unknown as ConfigService;

  afterEach(() => {
    vi.mocked(connect).mockReset();
  });

  it('marks the connection ready and runs publisher setup before consumers', async () => {
    const order: string[] = [];
    let setup: ((connection: unknown) => Promise<void>) | undefined;
    const recovering = Object.assign(new EventEmitter(), {
      close: vi.fn().mockResolvedValue(undefined),
    });
    vi.mocked(connect).mockImplementation(async (_options, socketOptions) => {
      setup = (socketOptions as { recovery?: { setup?: typeof setup } } | undefined)?.recovery?.setup;
      return recovering as never;
    });

    const service = new RabbitmqService(config);
    service.onConnect(async () => {
      order.push(`consumer-ready:${service.isReady()}`);
    }, 'consumer');
    service.onConnect(async () => {
      order.push(`publisher-ready:${service.isReady()}`);
    }, 'publisher');

    const started = service.onApplicationBootstrap();
    await vi.waitFor(() => expect(setup).toBeTypeOf('function'));
    const connection = { id: 'conn' };
    await setup?.(connection);
    recovering.emit('connect', connection);
    await started;

    expect(order).toEqual(['publisher-ready:true', 'consumer-ready:true']);
    await service.onApplicationShutdown();
  });

  it('reruns publisher setup before consumers after reconnect', async () => {
    const order: string[] = [];
    let setup: ((connection: unknown) => Promise<void>) | undefined;
    const recovering = Object.assign(new EventEmitter(), {
      close: vi.fn().mockResolvedValue(undefined),
    });
    vi.mocked(connect).mockImplementation(async (_options, socketOptions) => {
      setup = (socketOptions as { recovery?: { setup?: typeof setup } } | undefined)?.recovery?.setup;
      return recovering as never;
    });

    const service = new RabbitmqService(config);
    service.onConnect(async () => {
      order.push('publisher');
    }, 'publisher');
    service.onConnect(async () => {
      order.push('consumer');
    }, 'consumer');

    const started = service.onApplicationBootstrap();
    await vi.waitFor(() => expect(setup).toBeTypeOf('function'));
    await setup?.({ id: 'first' });
    recovering.emit('connect', { id: 'first' });
    await started;

    recovering.emit('disconnect', new Error('socket closed'));
    expect(service.isReady()).toBe(false);
    await setup?.({ id: 'second' });
    recovering.emit('connect', { id: 'second' });

    expect(order).toEqual(['publisher', 'consumer', 'publisher', 'consumer']);
    expect(service.isReady()).toBe(true);
    await service.onApplicationShutdown();
  });
});
