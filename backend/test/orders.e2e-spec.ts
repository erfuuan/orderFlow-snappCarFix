import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';

describe('Order creation (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let redis: import('../src/infrastructure/redis/redis.service.js').RedisService;
  let RabbitmqProducer: typeof import('../src/infrastructure/rabbitmq/rabbitmq.producer.js').RabbitmqProducer;
  let orderCreateRateLimitKey: typeof import('../src/modules/orders/orders.controller.js').orderCreateRateLimitKey;
  let rateLimit: number;
  let rateLimitWindowMs: number;
  let accessToken = '';

  beforeAll(async () => {
    const { AppModule } = await loadAppModule('--backend');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    ({ RabbitmqProducer } = await import('../src/infrastructure/rabbitmq/rabbitmq.producer.js'));
    const { RedisService } = await import('../src/infrastructure/redis/redis.service.js');
    ({ orderCreateRateLimitKey } = await import('../src/modules/orders/orders.controller.js'));
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    const config = app.get(ConfigService);
    rateLimit = config.getOrThrow<number>('orderCreateRateLimit.limit');
    rateLimitWindowMs = config.getOrThrow<number>('orderCreateRateLimit.windowMs');
    accessToken = await signupAccessToken(app);
  });

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
  });

  const http = () => authedRequest(app, accessToken);

  async function createCustomer() {
    const created = await http().get('/api/v1/auth/me').expect(200);
    return created.body as { id: string };
  }

  async function createDigital(price = '100000') {
    const created = await http()
      .post('/api/v1/products')
      .send({ name: `دیجیتال ${randomUUID()}`, type: 'DIGITAL', price })
      .expect(201);
    return created.body as { id: string; price: string };
  }

  async function createSubscription(price = '200000') {
    const created = await http()
      .post('/api/v1/products')
      .send({ name: `اشتراک ${randomUUID()}`, type: 'SUBSCRIPTION', price, subscriptionDurationDays: 30 })
      .expect(201);
    return created.body as { id: string };
  }

  async function createPhysical(price = '300000') {
    const created = await http()
      .post('/api/v1/products')
      .send({ name: `فیزیکی ${randomUUID()}`, type: 'PHYSICAL', price, initialInventoryQuantity: 8 })
      .expect(201);
    return created.body as { id: string };
  }

  async function withFailingInsert(table: 'payments' | 'order_events' | 'outbox_events', run: () => Promise<void>) {
    const suffix = randomUUID().replaceAll('-', '');
    const fn = `orderflow_fail_${suffix}`;
    const trigger = `orderflow_fail_${suffix}_trg`;
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'forced ${table} failure';
      END;
      $$ LANGUAGE plpgsql;
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER ${trigger}
      BEFORE INSERT ON ${table}
      FOR EACH ROW
      EXECUTE FUNCTION ${fn}();
    `);
    try {
      await run();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${trigger} ON ${table}`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
    }
  }

  it('rejects invalid create-order input', async () => {
    const product = await createDigital();
    const payload = { items: [{ productId: product.id, quantity: 1 }] };

    await http().post('/api/v1/orders').send(payload).expect(400);
    await http().post('/api/v1/orders').set('Idempotency-Key', randomUUID()).send({ ...payload, customerId: 'not-a-uuid' }).expect(400);
    await http().post('/api/v1/orders').set('Idempotency-Key', randomUUID()).send({ items: [] }).expect(400);
    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ items: [{ productId: 'bad-id', quantity: 1 }] })
      .expect(400);
    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ items: [{ productId: product.id, quantity: 0 }] })
      .expect(400);
    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ items: [{ productId: product.id, quantity: 1.5 }] })
      .expect(400);
    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({
        items: [
          { productId: product.id, quantity: 1 },
          { productId: product.id, quantity: 1 },
        ],
      })
      .expect(400);
    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ items: [{ productId: product.id, quantity: 2 }] })
      .expect(400);
    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ ...payload, totalAmount: '1' })
      .expect(400);
    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ customerId: randomUUID(), items: [{ productId: product.id, quantity: 1 }] })
      .expect(400);
    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ items: [{ productId: randomUUID(), quantity: 1 }] })
      .expect(404);
  });

  it('uses the JWT customer and rejects an injected customerId', async () => {
    const customer = await createCustomer();
    const otherToken = await signupAccessToken(app);
    const otherCustomer = await authedRequest(app, otherToken).get('/api/v1/auth/me').then((response) => response.body as { id: string });
    const product = await createDigital();
    const items = [{ productId: product.id, quantity: 1 }];
    const { default: request } = await import('supertest');
    await request(app.getHttpServer()).post('/api/v1/orders').set('Idempotency-Key', randomUUID()).send({ items }).expect(401);
    await http().post('/api/v1/orders').set('Idempotency-Key', randomUUID()).send({ customerId: otherCustomer.id, items }).expect(400);
    const created = await http().post('/api/v1/orders').set('Idempotency-Key', randomUUID()).send({ items }).expect(201);
    expect(created.body.customerId).toBe(customer.id);
  });

  it('rejects inactive products and unsupported subscription quantities', async () => {
    const inactive = await createDigital();
    await http().patch(`/api/v1/products/${inactive.id}`).send({ status: 'INACTIVE' }).expect(200);
    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ items: [{ productId: inactive.id, quantity: 1 }] })
      .expect(400);

    const subscription = await createSubscription();
    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ items: [{ productId: subscription.id, quantity: 2 }] })
      .expect(400);
  });

  it('creates a mixed order with snapshots, payment, event and outbox rows', async () => {
    const customer = await createCustomer();
    const digital = await createDigital('100000');
    const subscription = await createSubscription('200000');
    const physical = await createPhysical('300000');
    const payload = {
      items: [
        { productId: digital.id, quantity: 1 },
        { productId: subscription.id, quantity: 1 },
        { productId: physical.id, quantity: 2 },
      ],
    };

    const created = await http().post('/api/v1/orders').set('Idempotency-Key', randomUUID()).send(payload).expect(201);
    expect(created.body).toMatchObject({
      customerId: customer.id,
      status: 'PENDING',
      paymentStatus: 'PENDING',
      totalAmount: '900000',
    });
    expect(created.body.requestHash).toBeUndefined();

    const stored = await prisma.order.findUniqueOrThrow({
      where: { id: created.body.id },
      include: { orderItems: true, payment: true, orderEvents: true },
    });
    expect(stored.totalAmount).toBe(900000n);
    expect(stored.orderItems).toHaveLength(3);
    expect(stored.payment?.amount).toBe(900000n);
    expect(stored.payment?.status).toBe('PENDING');
    expect(stored.payment?.attempts).toBe(0);
    expect(stored.orderEvents).toHaveLength(1);
    expect(stored.orderEvents[0]?.eventType).toBe('ORDER_CREATED');
    const subscriptionItem = stored.orderItems.find((item) => item.productType === 'SUBSCRIPTION');
    expect(subscriptionItem?.subscriptionDurationDays).toBe(30);
    expect(subscriptionItem?.unitPrice).toBe(200000n);
    const physicalItem = stored.orderItems.find((item) => item.productType === 'PHYSICAL');
    expect(physicalItem?.quantity).toBe(2);
    expect(physicalItem?.totalAmount).toBe(600000n);
    const outbox = await prisma.outboxEvent.findMany({ where: { aggregateId: stored.payment!.id } });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.eventType).toBe('PAYMENT_REQUESTED');
    expect(outbox[0]?.status).toBe('PENDING');
    expect(outbox[0]?.attempts).toBe(0);
    expect(outbox[0]?.payload).toMatchObject({ orderId: stored.id, paymentId: stored.payment!.id });
  });

  it('replays the same request, including reordered items, and rejects a different body', async () => {
    const otherToken = await signupAccessToken(app);
    const digital = await createDigital();
    const physical = await createPhysical();
    const key = randomUUID();
    const payload = {
      items: [
        { productId: digital.id, quantity: 1 },
        { productId: physical.id, quantity: 2 },
      ],
    };

    const created = await http().post('/api/v1/orders').set('Idempotency-Key', key).send(payload).expect(201);
    const replay = await http().post('/api/v1/orders').set('Idempotency-Key', key).send(payload).expect(200);
    expect(replay.body.id).toBe(created.body.id);

    const reordered = await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', key)
      .send({ items: [...payload.items].toReversed() })
      .expect(200);
    expect(reordered.body.id).toBe(created.body.id);

    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', key)
      .send({ items: [{ productId: digital.id, quantity: 1 }] })
      .expect(409);

    const other = await authedRequest(app, otherToken)
      .post('/api/v1/orders')
      .set('Idempotency-Key', key)
      .send({ items: [{ productId: digital.id, quantity: 1 }] })
      .expect(201);
    expect(other.body.id).not.toBe(created.body.id);
  });

  it('replays after a product price change or deactivation', async () => {
    const product = await createDigital('150000');
    const key = randomUUID();
    const payload = { items: [{ productId: product.id, quantity: 1 }] };
    const created = await http().post('/api/v1/orders').set('Idempotency-Key', key).send(payload).expect(201);

    await http().patch(`/api/v1/products/${product.id}`).send({ price: '175000' }).expect(200);
    const afterPrice = await http().post('/api/v1/orders').set('Idempotency-Key', key).send(payload).expect(200);
    expect(afterPrice.body.id).toBe(created.body.id);
    expect(afterPrice.body.totalAmount).toBe('150000');

    await http().patch(`/api/v1/products/${product.id}`).send({ status: 'INACTIVE' }).expect(200);
    const afterInactive = await http().post('/api/v1/orders').set('Idempotency-Key', key).send(payload).expect(200);
    expect(afterInactive.body.id).toBe(created.body.id);
  });

  it('creates only one order for 20 concurrent duplicate requests', async () => {
    const customer = await createCustomer();
    const digital = await createDigital();
    const physical = await createPhysical();
    const payload = {
      items: [
        { productId: digital.id, quantity: 1 },
        { productId: physical.id, quantity: 3 },
      ],
    };
    const key = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => http().post('/api/v1/orders').set('Idempotency-Key', key).send(payload)),
    );

    const successful = responses.filter((response) => response.status === 200 || response.status === 201);
    expect(successful).toHaveLength(20);
    expect(new Set(successful.map((response) => response.body.id)).size).toBe(1);
    expect(responses.some((response) => response.status === 201)).toBe(true);

    const orders = await prisma.order.findMany({ where: { customerId: customer.id, idempotencyKey: key } });
    expect(orders).toHaveLength(1);
    const orderId = orders[0].id;
    expect(await prisma.orderItem.count({ where: { orderId } })).toBe(2);
    expect(await prisma.payment.count({ where: { orderId } })).toBe(1);
    expect(await prisma.orderEvent.count({ where: { orderId, eventType: 'ORDER_CREATED' } })).toBe(1);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId } });
    expect(await prisma.outboxEvent.count({ where: { aggregateId: payment.id, eventType: 'PAYMENT_REQUESTED' } })).toBe(1);
  }, 30_000);

  it.each(['payments', 'order_events', 'outbox_events'] as const)('rolls back the order when %s insert fails', async (table) => {
    const customer = await createCustomer();
    const product = await createDigital();
    const key = randomUUID();

    const before = await Promise.all([
      prisma.orderItem.count({ where: { order: { customerId: customer.id } } }),
      prisma.payment.count({ where: { order: { customerId: customer.id } } }),
      prisma.orderEvent.count({ where: { order: { customerId: customer.id } } }),
    ]);
    await withFailingInsert(table, async () => {
      await http()
        .post('/api/v1/orders')
        .set('Idempotency-Key', key)
        .send({ items: [{ productId: product.id, quantity: 1 }] })
        .expect(500);
    });

    expect(await prisma.order.count({ where: { customerId: customer.id, idempotencyKey: key } })).toBe(0);
    expect(await prisma.orderItem.count({ where: { order: { customerId: customer.id } } })).toBe(before[0]);
    expect(await prisma.payment.count({ where: { order: { customerId: customer.id } } })).toBe(before[1]);
    expect(await prisma.orderEvent.count({ where: { order: { customerId: customer.id } } })).toBe(before[2]);
  });

  it('persists a committed order even if RabbitMQ publishing would fail', async () => {
    const product = await createDigital();
    const producer = app.get(RabbitmqProducer);
    const spy = vi.spyOn(producer, 'publish').mockRejectedValue(new Error('rabbitmq unavailable'));

    try {
      const created = await http()
        .post('/api/v1/orders')
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: product.id, quantity: 1 }] })
        .expect(201);
      expect(await prisma.order.count({ where: { id: created.body.id } })).toBe(1);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps idempotency when Redis rate limiting is unavailable', async () => {
    const customer = await createCustomer();
    const product = await createDigital();
    const payload = { items: [{ productId: product.id, quantity: 1 }] };
    const key = randomUUID();
    const spy = vi.spyOn(redis, 'consumeRateLimit').mockRejectedValue(new Error('redis unavailable'));

    try {
      const created = await http().post('/api/v1/orders').set('Idempotency-Key', key).send(payload).expect(201);
      const replay = await http().post('/api/v1/orders').set('Idempotency-Key', key).send(payload).expect(200);
      expect(replay.body.id).toBe(created.body.id);
      expect(await prisma.order.count({ where: { customerId: customer.id, idempotencyKey: key } })).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('returns 429 when the order creation rate limit is exceeded', async () => {
    const addresses = ['127.0.0.1', '::ffff:127.0.0.1', '::1', 'unknown'];
    try {
      for (const address of addresses) {
        for (let hit = 0; hit < rateLimit; hit += 1) {
          await redis.consumeRateLimit(orderCreateRateLimitKey(address), rateLimit, rateLimitWindowMs);
        }
      }

      const product = await createDigital();
      await http()
        .post('/api/v1/orders')
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: product.id, quantity: 1 }] })
        .expect(429);
    } finally {
      await Promise.all(addresses.map((address) => redis.client.del(`ratelimit:${orderCreateRateLimitKey(address)}`)));
    }
  });
});
