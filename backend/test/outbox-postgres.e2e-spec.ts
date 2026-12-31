import { randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import configuration from '../src/config/configuration.js';
import { ENV_FILE, validateEnv } from '../src/config/env.validation.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { OutboxStatus } from '../src/infrastructure/outbox/enums/outbox-status.enum.js';
import { OutboxService, type ClaimedOutboxEvent } from '../src/infrastructure/outbox/services/outbox.service.js';

const MAX_ATTEMPTS = 10;
const LEASE_MS = 60_000;

describe('Outbox PostgreSQL claiming (e2e)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let outbox: OutboxService;
  const createdIds: string[] = [];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: [ENV_FILE, '.env', '../.env'],
          load: [configuration],
          validate: validateEnv,
        }),
        DatabaseModule,
      ],
      providers: [OutboxService],
    })
      .setLogger({ log() {}, error() {}, warn() {} })
      .compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    outbox = moduleRef.get(OutboxService);
  });

  afterAll(async () => {
    if (createdIds.length > 0) {
      await prisma.outboxEvent.deleteMany({ where: { id: { in: createdIds } } });
    }
    await moduleRef?.close();
  });

  afterEach(async () => {
    if (createdIds.length === 0) return;
    await prisma.outboxEvent.deleteMany({ where: { id: { in: createdIds } } });
    createdIds.length = 0;
  });

  async function insertEvent(overrides: Record<string, unknown> = {}) {
    const paymentId = randomUUID();
    const orderId = randomUUID();
    const row = await prisma.outboxEvent.create({
      data: {
        eventId: randomUUID(),
        eventType: 'PAYMENT_REQUESTED',
        aggregateType: 'payment',
        aggregateId: paymentId,
        payload: { orderId, paymentId },
        status: OutboxStatus.PENDING,
        ...overrides,
      },
    });
    createdIds.push(row.id);
    return row;
  }

  async function releaseForeignClaims(claimed: ClaimedOutboxEvent[]): Promise<ClaimedOutboxEvent[]> {
    const owned: ClaimedOutboxEvent[] = [];
    for (const event of claimed) {
      if (createdIds.includes(event.id)) {
        owned.push(event);
        continue;
      }
      await prisma.$executeRaw`
        UPDATE outbox_events
        SET
          status = 'PENDING'::outbox_status,
          attempts = GREATEST(attempts - 1, 0),
          processing_token = NULL,
          processing_expires_at = NULL,
          updated_at = NOW()
        WHERE id = ${event.id}::uuid
          AND status = 'PROCESSING'::outbox_status
          AND processing_token = ${event.processingToken}::uuid
      `;
    }
    return owned;
  }

  async function claimCreated(limit: number): Promise<ClaimedOutboxEvent[]> {
    const owned: ClaimedOutboxEvent[] = [];
    const remaining = new Set(createdIds);
    for (let attempt = 0; attempt < 8 && remaining.size > 0; attempt += 1) {
      const claimed = await releaseForeignClaims(await outbox.claimEligible(Math.max(limit, 100), MAX_ATTEMPTS, LEASE_MS));
      for (const event of claimed) {
        owned.push(event);
        remaining.delete(event.id);
      }
      if (claimed.length === 0) break;
    }
    return owned;
  }

  it('lets concurrent claimers take disjoint events with unique tokens', async () => {
    const rows = await Promise.all(Array.from({ length: 12 }, () => insertEvent()));
    const ids = new Set(rows.map((row) => row.id));

    const batches = await Promise.all([
      outbox.claimEligible(100, MAX_ATTEMPTS, LEASE_MS),
      outbox.claimEligible(100, MAX_ATTEMPTS, LEASE_MS),
      outbox.claimEligible(100, MAX_ATTEMPTS, LEASE_MS),
    ]);
    const restored = await Promise.all(batches.map((batch) => releaseForeignClaims(batch)));
    const claimed = restored.flat();
    const claimedTestEvents = claimed.filter((event) => ids.has(event.id));

    expect(new Set(claimedTestEvents.map((event) => event.id)).size).toBe(claimedTestEvents.length);
    expect(new Set(claimedTestEvents.map((event) => event.processingToken)).size).toBe(claimedTestEvents.length);
    expect(claimedTestEvents.every((event) => event.attempts === 1)).toBe(true);
    expect(claimedTestEvents.length).toBeGreaterThan(0);

    const leftover = await claimCreated(100);
    expect(claimedTestEvents.length + leftover.length).toBe(rows.length);
  });

  it('recovers an expired lease and issues a new processing token', async () => {
    const row = await insertEvent({
      status: OutboxStatus.PROCESSING,
      attempts: 1,
      processingToken: randomUUID(),
      processingExpiresAt: new Date(Date.now() - 1000),
    });
    const originalToken = row.processingToken;

    const recovered = await outbox.recoverExpiredLeases(20, MAX_ATTEMPTS);
    expect(recovered.some((event) => event.id === row.id && event.status === OutboxStatus.PENDING)).toBe(true);

    const claimed = (await claimCreated(20)).find((event) => event.id === row.id);
    expect(claimed).toBeDefined();
    expect(claimed?.processingToken).not.toBe(originalToken);
    expect(claimed?.attempts).toBe(2);
  });

  it('rejects a stale worker after another worker reclaims the event', async () => {
    const row = await insertEvent();
    const claimedA = (await claimCreated(50)).find((event) => event.id === row.id);
    expect(claimedA).toBeDefined();

    await prisma.$executeRaw`
      UPDATE outbox_events
      SET processing_expires_at = NOW() - INTERVAL '1 second'
      WHERE id = ${row.id}::uuid
    `;
    await outbox.recoverExpiredLeases(50, MAX_ATTEMPTS);
    const claimedB = (await claimCreated(50)).find((event) => event.id === row.id);
    expect(claimedB).toBeDefined();
    expect(claimedB?.processingToken).not.toBe(claimedA?.processingToken);

    await expect(outbox.markPublished(row.id, claimedA!.processingToken)).resolves.toBe(false);
    const stored = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: row.id } });
    expect(stored.status).toBe(OutboxStatus.PROCESSING);
    expect(stored.processingToken).toBe(claimedB?.processingToken);
  });

  it('honours retry eligibility, terminal statuses, and valid leases', async () => {
    const future = await insertEvent({ nextRetryAt: new Date(Date.now() + 60_000) });
    const eligible = await insertEvent({ nextRetryAt: null });
    const published = await insertEvent({ status: OutboxStatus.PUBLISHED, publishedAt: new Date() });
    const failed = await insertEvent({ status: OutboxStatus.FAILED, attempts: 10 });
    const activeLease = await insertEvent({
      status: OutboxStatus.PROCESSING,
      attempts: 1,
      processingToken: randomUUID(),
      processingExpiresAt: new Date(Date.now() + 60_000),
    });
    const exhausted = await insertEvent({
      status: OutboxStatus.PROCESSING,
      attempts: 10,
      processingToken: randomUUID(),
      processingExpiresAt: new Date(Date.now() - 1000),
    });

    const claimed = await releaseForeignClaims(await outbox.claimEligible(200, MAX_ATTEMPTS, LEASE_MS));
    const claimedIds = new Set(claimed.map((event) => event.id));
    expect(claimedIds.has(eligible.id)).toBe(true);
    expect(claimedIds.has(future.id)).toBe(false);
    expect(claimedIds.has(published.id)).toBe(false);
    expect(claimedIds.has(failed.id)).toBe(false);

    const recovered = await outbox.recoverExpiredLeases(100, MAX_ATTEMPTS);
    expect(recovered.some((event) => event.id === exhausted.id && event.status === OutboxStatus.FAILED)).toBe(true);
    expect(recovered.some((event) => event.id === activeLease.id)).toBe(false);

    const stillOwned = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: activeLease.id } });
    expect(stillOwned.status).toBe(OutboxStatus.PROCESSING);
    expect(stillOwned.processingToken).toBe(activeLease.processingToken);
  });
});
