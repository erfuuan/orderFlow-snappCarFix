import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { connectRabbit } from './rabbitmq-connect.js';
import { loadEnv } from '../src/config/env.validation.js';
import {
  ORDERFLOW_EVENTS_EXCHANGE,
  PAYMENT_REQUESTED_ROUTING_KEY,
} from '../src/infrastructure/outbox/outbox.constants.js';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule, withoutSharedDigitalConsumer } from './load-app-module.js';

describe('Outbox publisher (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let OutboxPublisherService: typeof import('../src/infrastructure/outbox/services/outbox-publisher.service.js').OutboxPublisherService;
  let OutboxService: typeof import('../src/infrastructure/outbox/services/outbox.service.js').OutboxService;
  let RabbitmqProducer: typeof import('../src/infrastructure/rabbitmq/rabbitmq.producer.js').RabbitmqProducer;
  let accessToken = '';

  beforeAll(async () => {
    const { AppModule } = await loadAppModule('--all');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    ({ OutboxPublisherService } = await import('../src/infrastructure/outbox/services/outbox-publisher.service.js'));
    ({ OutboxService } = await import('../src/infrastructure/outbox/services/outbox.service.js'));
    ({ RabbitmqProducer } = await import('../src/infrastructure/rabbitmq/rabbitmq.producer.js'));
    const moduleRef = await (
      await withoutSharedDigitalConsumer(Test.createTestingModule({ imports: [AppModule.forRoot()] }))
    ).compile();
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

  async function createPaidReadyOrder() {
    const customer = await http()
      .post('/api/v1/customers')
      .send({ firstName: 'ناشر', lastName: 'صندوق' })
      .expect(201);
    const product = await http()
      .post('/api/v1/products')
      .send({ name: `دیجیتال ${randomUUID()}`, type: 'DIGITAL', price: '120000' })
      .expect(201);
    const created = await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ customerId: customer.body.id, items: [{ productId: product.body.id, quantity: 1 }] })
      .expect(201);
    return created.body as { id: string };
  }

  async function waitForPublished(orderId: string) {
    const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId } });
    await vi.waitFor(
      async () => {
        const event = await prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: payment.id } });
        expect(event.status).toBe('PUBLISHED');
      },
      { timeout: 10_000, interval: 200 },
    );
    return prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: payment.id } });
  }

  async function withPaymentTap<T>(
    run: (read: (messageId: string) => Promise<import('amqplib').GetMessage>) => Promise<T>,
  ): Promise<T> {
    const env = loadEnv();
    const connection = await connectRabbit(env);
    const channel = await connection.createChannel();
    const isolated = await channel.assertQueue('', { exclusive: true, autoDelete: true });
    await channel.bindQueue(isolated.queue, ORDERFLOW_EVENTS_EXCHANGE, PAYMENT_REQUESTED_ROUTING_KEY);
    const read = async (messageId: string) => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const message = await channel.get(isolated.queue, { noAck: true });
        if (!message) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          continue;
        }
        if (message.properties.messageId === messageId) return message;
      }
      throw new Error(`Timed out waiting for payment message ${messageId}`);
    };
    try {
      return await run(read);
    } finally {
      await channel.close().catch(() => undefined);
      await connection.close().catch(() => undefined);
    }
  }

  it('registers the publisher in --all mode', () => {
    expect(app.get(OutboxPublisherService)).toBeInstanceOf(OutboxPublisherService);
  });

  it('publishes a committed PAYMENT_REQUESTED event and clears ownership', async () => {
    await withPaymentTap(async (read) => {
      const order = await createPaidReadyOrder();
      const stored = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
        include: { orderItems: true, payment: true, orderEvents: true },
      });
      expect(stored.status).toBe('PENDING');
      expect(stored.payment?.status).toBe('PENDING');
      expect(stored.orderItems.every((item) => item.status === 'PENDING')).toBe(true);
      expect(stored.orderEvents[0]?.eventType).toBe('ORDER_CREATED');

      const event = await waitForPublished(order.id);
      expect(event.processingToken).toBeNull();
      expect(event.processingExpiresAt).toBeNull();
      expect(event.publishedAt).not.toBeNull();

      const message = await read(event.id);
      expect(message.properties.messageId).toBe(event.id);
      expect(message.properties.correlationId).toBe(order.id);
      expect(JSON.parse(message.content.toString()).messageId).toBe(event.id);
    });
  });

  it('keeps the event recoverable while RabbitMQ publishing is unavailable', async () => {
    const producer = app.get(RabbitmqProducer);
    const spy = vi.spyOn(producer, 'publish').mockRejectedValue(new Error('rabbitmq unavailable'));
    let orderId = '';
    try {
      const order = await createPaidReadyOrder();
      orderId = order.id;
      const payment = await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } });
      await vi.waitFor(
        async () => {
          const event = await prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: payment.id } });
          expect(['PENDING', 'PROCESSING']).toContain(event.status);
          expect(event.status).not.toBe('PUBLISHED');
        },
        { timeout: 4000, interval: 200 },
      );
    } finally {
      spy.mockRestore();
    }

    const event = await waitForPublished(orderId);
    expect(event.status).toBe('PUBLISHED');
  });

  it('republishes with the same message id after a crash following broker confirmation', async () => {
    const publisher = app.get(OutboxPublisherService);
    const outbox = app.get(OutboxService);
    const producer = app.get(RabbitmqProducer);
    await publisher.onModuleDestroy();

    const paymentId = randomUUID();
    const orderId = randomUUID();
    const row = await prisma.outboxEvent.create({
      data: {
        eventId: randomUUID(),
        eventType: 'PAYMENT_REQUESTED',
        aggregateType: 'payment',
        aggregateId: paymentId,
        payload: { orderId, paymentId },
        status: 'PENDING',
      },
    });

    try {
      await withPaymentTap(async (read) => {
        const [claimed] = (await outbox.claimEligible(20, 10, 60_000)).filter((event) => event.id === row.id);
        expect(claimed).toBeDefined();
        await producer.publish(
          'orderflow.events',
          'payment.requested',
          {
            messageId: row.id,
            eventType: 'PAYMENT_REQUESTED',
            version: 1,
            correlationId: orderId,
            occurredAt: row.createdAt.toISOString(),
            payload: { orderId, paymentId },
          },
          { messageId: row.id, correlationId: orderId, type: 'PAYMENT_REQUESTED' },
        );

        await prisma.$executeRaw`
          UPDATE outbox_events
          SET processing_expires_at = NOW() - INTERVAL '1 second'
          WHERE id = ${row.id}::uuid
        `;
        await outbox.recoverExpiredLeases(20, 10);
        const [reclaimed] = (await outbox.claimEligible(20, 10, 60_000)).filter((event) => event.id === row.id);
        expect(reclaimed?.processingToken).not.toBe(claimed?.processingToken);
        await producer.publish(
          'orderflow.events',
          'payment.requested',
          {
            messageId: row.id,
            eventType: 'PAYMENT_REQUESTED',
            version: 1,
            correlationId: orderId,
            occurredAt: row.createdAt.toISOString(),
            payload: { orderId, paymentId },
          },
          { messageId: row.id, correlationId: orderId, type: 'PAYMENT_REQUESTED' },
        );
        expect(reclaimed).toBeDefined();
        await outbox.markPublished(row.id, reclaimed.processingToken);

        const first = await read(row.id);
        const second = await read(row.id);
        expect(first.properties.messageId).toBe(row.id);
        expect(second.properties.messageId).toBe(row.id);
      });
    } finally {
      await prisma.outboxEvent.deleteMany({ where: { id: row.id } });
    }
  });
});
