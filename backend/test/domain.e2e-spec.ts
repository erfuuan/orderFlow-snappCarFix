import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';

describe('Customers, products and orders (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let OutboxService: typeof import('../src/infrastructure/outbox/services/outbox.service.js').OutboxService;
  let accessToken = '';

  beforeAll(async () => {
    const { AppModule } = await loadAppModule('--backend');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    ({ OutboxService } = await import('../src/infrastructure/outbox/services/outbox.service.js'));
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    accessToken = await signupAccessToken(app);
  });

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
  });

  const http = () => authedRequest(app, accessToken);

  it('creates a customer, rejects duplicates, paginates, and returns 404', async () => {
    const phone = `0912${Math.floor(Math.random() * 1_000_0000).toString().padStart(7, '0')}`;
    const created = await http()
      .post('/api/v1/customers')
      .send({ firstName: 'مشتری', lastName: 'آزمایشی', phone })
      .expect(201);
    expect(created.body.phone).toBe(phone);

    await http().post('/api/v1/customers').send({ firstName: 'مشتری', lastName: 'تکراری', phone }).expect(409);
    await http().get('/api/v1/customers/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa').expect(404);

    const list = await http().get('/api/v1/customers').query({ page: 1, limit: 5, search: phone }).expect(200);
    expect(list.body.meta).toMatchObject({ page: 1, limit: 5 });
    expect(list.body.data.some((row: { phone: string }) => row.phone === phone)).toBe(true);
  });

  it('creates DIGITAL, SUBSCRIPTION and PHYSICAL products and rejects invalid type fields', async () => {
    const digital = await http()
      .post('/api/v1/products')
      .send({ name: `دیجیتال ${randomUUID()}`, type: 'DIGITAL', price: '120000' })
      .expect(201);
    expect(digital.body.price).toBe('120000');
    expect(typeof digital.body.price).toBe('string');

    await http()
      .post('/api/v1/products')
      .send({ name: `اشتراک ${randomUUID()}`, type: 'SUBSCRIPTION', price: '200000', subscriptionDurationDays: 30 })
      .expect(201);

    const physical = await http()
      .post('/api/v1/products')
      .send({ name: `فیزیکی ${randomUUID()}`, type: 'PHYSICAL', price: '150000', initialInventoryQuantity: 7 })
      .expect(201);
    expect(physical.body.availableQuantity).toBe(7);

    await http()
      .post('/api/v1/products')
      .send({ name: 'دیجیتال نامعتبر', type: 'DIGITAL', price: '1000', initialInventoryQuantity: 1 })
      .expect(400);
    await http().post('/api/v1/products').send({ name: 'قیمت منفی', type: 'DIGITAL', price: '-5' }).expect(400);
  });

  it('rolls back product creation when inventory insert fails', async () => {
    const name = `rollback-${randomUUID()}`;
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION orderflow_fail_inventory() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'forced inventory failure';
      END;
      $$ LANGUAGE plpgsql;
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER orderflow_fail_inventory
      BEFORE INSERT ON inventories
      FOR EACH ROW
      EXECUTE FUNCTION orderflow_fail_inventory();
    `);

    try {
      await http()
        .post('/api/v1/products')
        .send({ name, type: 'PHYSICAL', price: '1000', initialInventoryQuantity: 3 })
        .expect(500);
      expect(await prisma.product.count({ where: { name } })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS orderflow_fail_inventory ON inventories');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS orderflow_fail_inventory()');
    }
  });

  it('creates a mixed order atomically and honors idempotency', async () => {
    const customer = await http()
      .post('/api/v1/customers')
      .send({ firstName: 'خریدار', lastName: 'ترکیبی', phone: `0912${Date.now().toString().slice(-7)}` })
      .expect(201);

    const digital = await http()
      .post('/api/v1/products')
      .send({ name: `دیجیتال سفارش ${randomUUID()}`, type: 'DIGITAL', price: '100000' })
      .expect(201);
    const subscription = await http()
      .post('/api/v1/products')
      .send({
        name: `اشتراک سفارش ${randomUUID()}`,
        type: 'SUBSCRIPTION',
        price: '200000',
        subscriptionDurationDays: 30,
      })
      .expect(201);
    const physical = await http()
      .post('/api/v1/products')
      .send({ name: `فیزیکی سفارش ${randomUUID()}`, type: 'PHYSICAL', price: '300000', initialInventoryQuantity: 9 })
      .expect(201);

    const payload = {
      customerId: customer.body.id,
      items: [
        { productId: digital.body.id, quantity: 1 },
        { productId: subscription.body.id, quantity: 1 },
        { productId: physical.body.id, quantity: 2 },
      ],
    };
    const key = randomUUID();

    await http().post('/api/v1/orders').send(payload).expect(400);
    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', key)
      .send({ ...payload, items: [{ productId: digital.body.id, quantity: 2 }] })
      .expect(400);
    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({
        customerId: customer.body.id,
        items: [
          { productId: digital.body.id, quantity: 1 },
          { productId: digital.body.id, quantity: 1 },
        ],
      })
      .expect(400);

    const created = await http().post('/api/v1/orders').set('Idempotency-Key', key).send(payload).expect(201);
    expect(created.body).toMatchObject({
      customerId: customer.body.id,
      status: 'PENDING',
      paymentStatus: 'PENDING',
      totalAmount: '900000',
    });
    expect(typeof created.body.totalAmount).toBe('string');

    const replay = await http().post('/api/v1/orders').set('Idempotency-Key', key).send(payload).expect(200);
    expect(replay.body.id).toBe(created.body.id);

    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', key)
      .send({ customerId: customer.body.id, items: [{ productId: digital.body.id, quantity: 1 }] })
      .expect(409);

    const stored = await prisma.order.findMany({ where: { customerId: customer.body.id, idempotencyKey: key } });
    expect(stored).toHaveLength(1);

    const detail = await http().get(`/api/v1/orders/${created.body.id}`).expect(200);
    expect(detail.body.items).toHaveLength(3);
    expect(detail.body.payment.amount).toBe('900000');
    expect(detail.body.events[0].eventType).toBe('ORDER_CREATED');
    expect(detail.body.items.find((item: { productType: string }) => item.productType === 'SUBSCRIPTION').subscriptionDurationDays).toBe(30);
    expect(detail.body.requestHash).toBeUndefined();

    const payment = await prisma.payment.findUnique({ where: { orderId: created.body.id } });
    const events = await prisma.orderEvent.findMany({ where: { orderId: created.body.id } });
    const outbox = await prisma.outboxEvent.findMany({ where: { aggregateId: payment!.id } });
    expect(payment?.amount).toBe(900000n);
    expect(events).toHaveLength(1);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.eventType).toBe('PAYMENT_REQUESTED');
    expect(outbox[0]?.status).toBe('PENDING');
  });

  it('creates only one order for concurrent duplicate requests', async () => {
    const customer = await http()
      .post('/api/v1/customers')
      .send({ firstName: 'خریدار', lastName: 'همزمان' })
      .expect(201);
    const product = await http()
      .post('/api/v1/products')
      .send({ name: `دیجیتال همزمان ${randomUUID()}`, type: 'DIGITAL', price: '110000' })
      .expect(201);

    const payload = { customerId: customer.body.id, items: [{ productId: product.body.id, quantity: 1 }] };
    const key = randomUUID();
    const [first, second] = await Promise.all([
      http().post('/api/v1/orders').set('Idempotency-Key', key).send(payload),
      http().post('/api/v1/orders').set('Idempotency-Key', key).send(payload),
    ]);

    const statuses = [first.status, second.status].toSorted((left, right) => left - right);
    expect(statuses[0]).toBe(200);
    expect(statuses[1]).toBe(201);
    expect(first.body.id).toBe(second.body.id);
    expect(await prisma.order.count({ where: { customerId: customer.body.id, idempotencyKey: key } })).toBe(1);
  });

  it('rolls back the order transaction when outbox insert fails', async () => {
    const customer = await http()
      .post('/api/v1/customers')
      .send({ firstName: 'خریدار', lastName: 'بازگشت' })
      .expect(201);
    const product = await http()
      .post('/api/v1/products')
      .send({ name: `دیجیتال بازگشت ${randomUUID()}`, type: 'DIGITAL', price: '100000' })
      .expect(201);

    const outbox = app.get(OutboxService);
    const spy = vi.spyOn(outbox, 'insert').mockRejectedValueOnce(new Error('outbox insert failed'));
    const key = randomUUID();

    await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', key)
      .send({ customerId: customer.body.id, items: [{ productId: product.body.id, quantity: 1 }] })
      .expect(500);

    spy.mockRestore();
    expect(await prisma.order.count({ where: { customerId: customer.body.id, idempotencyKey: key } })).toBe(0);
    expect(await prisma.payment.count({ where: { order: { customerId: customer.body.id } } })).toBe(0);
  });
});
