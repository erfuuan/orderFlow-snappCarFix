import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';
import { DIGITAL_FULFILLMENT_CONSUMER_NAME } from '../src/modules/fulfillment/fulfillment.constants.js';

describe('Stale PENDING recovery budget after manual retry (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let fulfillment: import('../src/modules/fulfillment/fulfillment.service.js').FulfillmentService;
  let worker: import('../src/modules/digital/digital-worker.service.js').DigitalWorkerService;
  let accessToken = '';
  const cleanup: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    const { AppModule } = await loadAppModule('--backend');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    const { FulfillmentService } = await import('../src/modules/fulfillment/fulfillment.service.js');
    const { DigitalWorkerService } = await import('../src/modules/digital/digital-worker.service.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    fulfillment = app.get(FulfillmentService);
    worker = app.get(DigitalWorkerService);
    accessToken = await signupAccessToken(app);
  });

  afterEach(async () => {
    while (cleanup.length > 0) await cleanup.pop()?.();
  });

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
  });

  const http = () => authedRequest(app, accessToken);

  async function createPaidDigitalItem() {
    const customer = await prisma.customer.create({ data: { firstName: 'بازیابی', lastName: 'چرخه' } });
    const product = await prisma.product.create({
      data: { name: `دیجیتال ${randomUUID()}`, type: 'DIGITAL', price: 100000n },
    });
    const order = await prisma.order.create({
      data: {
        customerId: customer.id,
        status: 'PAID',
        totalAmount: 100000n,
        idempotencyKey: randomUUID(),
        requestHash: 'c'.repeat(64),
        orderItems: {
          create: {
            productId: product.id,
            productType: 'DIGITAL',
            quantity: 1,
            unitPrice: 100000n,
            totalAmount: 100000n,
            status: 'PENDING',
            maxAttempts: 3,
          },
        },
      },
      include: { orderItems: true },
    });
    await prisma.payment.create({
      data: {
        orderId: order.id,
        amount: order.totalAmount,
        status: 'SUCCEEDED',
        reference: `pay_${order.id}`,
        paidAt: new Date(),
      },
    });
    const item = order.orderItems[0];
    if (!item) throw new Error('expected digital item');
    await prisma.outboxEvent.create({
      data: {
        eventId: randomUUID(),
        eventType: 'DIGITAL_FULFILLMENT_REQUESTED',
        aggregateType: 'order_item',
        aggregateId: item.id,
        payload: { orderId: order.id, orderItemId: item.id, expectedAttempts: 0 },
        status: 'PUBLISHED',
        publishedAt: new Date(),
      },
    });
    cleanup.push(async () => {
      await prisma.digitalEntitlement.deleteMany({ where: { orderItemId: item.id } });
      await prisma.processedMessage.deleteMany({ where: { consumerName: DIGITAL_FULFILLMENT_CONSUMER_NAME } });
      await prisma.outboxEvent.deleteMany({ where: { aggregateId: item.id } });
      await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });
      await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
      await prisma.payment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.deleteMany({ where: { id: order.id } });
      await prisma.product.deleteMany({ where: { id: product.id } });
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    });
    return { order, item };
  }

  async function markPublished(itemId: string) {
    await prisma.outboxEvent.updateMany({
      where: { aggregateId: itemId, status: 'PENDING' },
      data: { status: 'PUBLISHED', publishedAt: new Date() },
    });
  }

  async function makeStale(itemId: string) {
    await prisma.$executeRaw`
      UPDATE order_items
      SET updated_at = NOW() - INTERVAL '2 minutes'
      WHERE id = ${itemId}::uuid
    `;
  }

  async function exhaustRecovery(orderId: string, itemId: string) {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await markPublished(itemId);
      await makeStale(itemId);
      const result = await fulfillment.recoverStalePendingFulfillmentItem(orderId, itemId, orderId);
      if (result === 'failed') return result;
    }
    throw new Error('recovery did not exhaust');
  }

  it('gives a new usable recovery budget after manual retry and can complete without duplicate access', async () => {
    const { order, item } = await createPaidDigitalItem();
    await expect(exhaustRecovery(order.id, item.id)).resolves.toBe('failed');
    const failed = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(failed.status).toBe('FAILED');
    expect(failed.failureReason).toBe('pending fulfillment recovery exhausted');
    expect(failed.attempts).toBe(0);

    const historical = await prisma.outboxEvent.count({ where: { aggregateId: item.id } });
    expect(historical).toBeGreaterThanOrEqual(4);

    await http().post(`/api/v1/orders/${order.id}/items/${item.id}/retry`).expect(202);
    const retried = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(retried.status).toBe('PENDING');
    expect(retried.attempts).toBe(0);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: item.id } })).toBe(historical + 1);

    await markPublished(item.id);
    await makeStale(item.id);
    await expect(fulfillment.recoverStalePendingFulfillmentItem(order.id, item.id, order.id)).resolves.toBe('recovered');

    await markPublished(item.id);
    await makeStale(item.id);
    const secondCycle = await fulfillment.recoverStalePendingFulfillmentItem(order.id, item.id, order.id);
    expect(secondCycle).toBe('recovered');

    const envelopes = (await prisma.outboxEvent.findMany({ where: { aggregateId: item.id } })).map((event) => ({
      messageId: event.eventId,
      eventType: 'DIGITAL_FULFILLMENT_REQUESTED' as const,
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, orderItemId: item.id, expectedAttempts: 0 },
    }));
    for (const envelope of envelopes) {
      await worker.processRequested(envelope);
    }
    const firstEnvelope = envelopes[0];
    if (!firstEnvelope) throw new Error('expected original fulfillment envelope');
    await worker.processRequested(firstEnvelope);

    const completed = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(completed.status).toBe('COMPLETED');
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBe(1);
    expect(await prisma.outboxEvent.count({ where: { aggregateId: item.id } })).toBeGreaterThan(historical);
  }, 60_000);

  it('exhausts recovery again only after the new cycle reaches its own event limit', async () => {
    const { order, item } = await createPaidDigitalItem();
    await expect(exhaustRecovery(order.id, item.id)).resolves.toBe('failed');
    await http().post(`/api/v1/orders/${order.id}/items/${item.id}/retry`).expect(202);
    const afterRetry = await prisma.outboxEvent.count({ where: { aggregateId: item.id } });
    await expect(exhaustRecovery(order.id, item.id)).resolves.toBe('failed');
    expect(await prisma.outboxEvent.count({ where: { aggregateId: item.id } })).toBeGreaterThan(afterRetry);
    const failed = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(failed.status).toBe('FAILED');
    expect(failed.attempts).toBe(0);

    await http().post(`/api/v1/orders/${order.id}/items/${item.id}/retry`).expect(202);
    await markPublished(item.id);
    await makeStale(item.id);
    const [first, second] = await Promise.all([
      fulfillment.recoverStalePendingFulfillmentItem(order.id, item.id, order.id),
      fulfillment.recoverStalePendingFulfillmentItem(order.id, item.id, order.id),
    ]);
    expect([first, second].filter((result) => result === 'recovered')).toHaveLength(1);
  }, 60_000);

  it('does not recover a delayed original message into a second entitlement after the retry cycle completes', async () => {
    const { order, item } = await createPaidDigitalItem();
    const original = await prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: item.id } });
    await expect(exhaustRecovery(order.id, item.id)).resolves.toBe('failed');
    await http().post(`/api/v1/orders/${order.id}/items/${item.id}/retry`).expect(202);

    await worker.processRequested({
      messageId: original.eventId,
      eventType: 'DIGITAL_FULFILLMENT_REQUESTED',
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, orderItemId: item.id, expectedAttempts: 0 },
    });
    const afterDelayed = await prisma.orderItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(afterDelayed.status).toBe('COMPLETED');
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBe(1);

    const retryEvent = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: item.id, eventId: { not: original.eventId } },
      orderBy: { createdAt: 'desc' },
    });
    await worker.processRequested({
      messageId: retryEvent.eventId,
      eventType: 'DIGITAL_FULFILLMENT_REQUESTED',
      version: 1,
      correlationId: order.id,
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, orderItemId: item.id, expectedAttempts: 0 },
    });
    expect(await prisma.digitalEntitlement.count({ where: { orderItemId: item.id } })).toBe(1);
  }, 60_000);
});
