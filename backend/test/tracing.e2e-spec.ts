import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { Test } from '@nestjs/testing';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';

describe('Distributed tracing (e2e)', () => {
  const originalArgv = process.argv;
  const originalTracing = process.env.TRACING_ENABLED;
  const exporter = new InMemorySpanExporter();
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let accessToken = '';
  let startTracing: typeof import('../src/infrastructure/observe/tracing/tracing.sdk.js').startTracing;
  let shutdownTracing: typeof import('../src/infrastructure/observe/tracing/tracing.sdk.js').shutdownTracing;
  let forceFlushTracing: typeof import('../src/infrastructure/observe/tracing/tracing.sdk.js').forceFlushTracing;
  let resetTracingForTests: typeof import('../src/infrastructure/observe/tracing/tracing.sdk.js').resetTracingForTests;
  let buildOutboxEnvelope: typeof import('../src/infrastructure/outbox/outbox-message.js').buildOutboxEnvelope;

  beforeAll(async () => {
    process.env.TRACING_ENABLED = 'true';
    ({ startTracing, shutdownTracing, forceFlushTracing, resetTracingForTests } = await import(
      '../src/infrastructure/observe/tracing/tracing.sdk.js'
    ));
    ({ buildOutboxEnvelope } = await import('../src/infrastructure/outbox/outbox-message.js'));
    startTracing({ enabled: true, exporter, serviceName: 'orderflow-api' });

    const { AppModule } = await loadAppModule('--backend');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    accessToken = await signupAccessToken(app);
  });

  afterAll(async () => {
    await app?.close();
    await shutdownTracing();
    resetTracingForTests();
    process.argv = originalArgv;
    if (originalTracing === undefined) delete process.env.TRACING_ENABLED;
    else process.env.TRACING_ENABLED = originalTracing;
  });

  const http = () => authedRequest(app, accessToken);

  async function createCustomer() {
    const created = await http().post('/api/v1/customers').send({ firstName: 'Trace', lastName: 'Buyer' }).expect(201);
    return created.body as { id: string };
  }

  async function createDigital() {
    const created = await http()
      .post('/api/v1/products')
      .send({ name: `trace-digital-${randomUUID()}`, type: 'DIGITAL', price: '100000' })
      .expect(201);
    return created.body as { id: string };
  }

  it('persists W3C trace context on order-created outbox events', async () => {
    exporter.reset();
    const customer = await createCustomer();
    const product = await createDigital();
    const created = await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ customerId: customer.id, items: [{ productId: product.id, quantity: 1 }] })
      .expect(201);

    const stored = await prisma.order.findUniqueOrThrow({
      where: { id: created.body.id },
      include: { payment: true },
    });
    const outbox = await prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: stored.payment!.id } });
    const payload = outbox.payload as { orderId: string; paymentId: string; traceContext?: { traceparent?: string } };
    expect(payload.orderId).toBe(created.body.id);
    expect(payload.traceContext?.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/);

    const envelope = buildOutboxEnvelope({
      id: outbox.id,
      eventType: outbox.eventType,
      payload: outbox.payload,
      createdAt: outbox.createdAt,
    });
    expect(envelope.payload).not.toHaveProperty('traceContext');
    expect(envelope.messageId).toBe(outbox.id);

    await forceFlushTracing();
    const names = exporter.getFinishedSpans().map((span) => span.name);
    expect(names).toEqual(expect.arrayContaining(['order.create', 'order.idempotency.check', 'order.persist', 'order.validate']));
    const serialized = JSON.stringify(
      exporter.getFinishedSpans().map((span) => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events,
      })),
    );
    expect(serialized).not.toContain('StrongPassword123');
    expect(serialized).not.toContain(accessToken);
  });

  it('keeps concurrent order traces isolated', async () => {
    exporter.reset();
    const customer = await createCustomer();
    const product = await createDigital();
    const [first, second] = await Promise.all([
      http()
        .post('/api/v1/orders')
        .set('Idempotency-Key', randomUUID())
        .send({ customerId: customer.id, items: [{ productId: product.id, quantity: 1 }] }),
      http()
        .post('/api/v1/orders')
        .set('Idempotency-Key', randomUUID())
        .send({ customerId: customer.id, items: [{ productId: product.id, quantity: 1 }] }),
    ]);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const orders = await prisma.order.findMany({
      where: { id: { in: [first.body.id, second.body.id] } },
      include: { payment: true },
    });
    const events = await prisma.outboxEvent.findMany({
      where: { aggregateId: { in: orders.map((order) => order.payment!.id) } },
    });
    const parents = events.map((event) => (event.payload as { traceContext?: { traceparent?: string } }).traceContext?.traceparent);
    expect(parents).toHaveLength(2);
    expect(parents[0]).toBeTruthy();
    expect(parents[1]).toBeTruthy();
    expect(parents[0]).not.toBe(parents[1]);
  });

  it('publishes historical outbox payloads that have no trace context', async () => {
    const customer = await createCustomer();
    const product = await createDigital();
    const created = await http()
      .post('/api/v1/orders')
      .set('Idempotency-Key', randomUUID())
      .send({ customerId: customer.id, items: [{ productId: product.id, quantity: 1 }] })
      .expect(201);
    const stored = await prisma.order.findUniqueOrThrow({
      where: { id: created.body.id },
      include: { payment: true },
    });
    const outbox = await prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: stored.payment!.id } });
    const historical = { ...(outbox.payload as Record<string, unknown>) };
    delete historical.traceContext;

    const envelope = buildOutboxEnvelope({
      id: outbox.id,
      eventType: outbox.eventType,
      payload: historical,
      createdAt: outbox.createdAt,
    });
    expect(envelope.payload).toMatchObject({ orderId: created.body.id });
    expect(envelope.payload).not.toHaveProperty('traceContext');
  });
});
