import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type OutboxEvent } from '../../../database/generated/client.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { OutboxStatus } from '../enums/outbox-status.enum.js';
import { attachTraceContextToPayload } from '../../observe/tracing/trace-context.js';

function isInputJsonObject(value: unknown): value is Prisma.InputJsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tracedOutboxPayload(payload: Prisma.InputJsonValue): Prisma.InputJsonValue {
  const traced = attachTraceContextToPayload(payload);
  return isInputJsonObject(traced) ? traced : payload;
}

export type OutboxInsertInput = {
  eventId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Prisma.InputJsonValue;
};

export type ClaimedOutboxEvent = {
  id: string;
  eventId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Prisma.JsonValue;
  status: OutboxStatus;
  attempts: number;
  nextRetryAt: Date | null;
  processingToken: string;
  processingExpiresAt: Date;
  publishedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type RecoveredOutboxEvent = {
  id: string;
  eventType: string;
  attempts: number;
  status: OutboxStatus;
};

export type OutboxStats = {
  pending: number;
  processing: number;
  failed: number;
  published: number;
  oldestEligiblePendingAgeMs: number | null;
  publicationLagMs: number | null;
};

type ClaimedRow = {
  id: string;
  eventId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Prisma.JsonValue;
  status: OutboxStatus;
  attempts: number;
  nextRetryAt: Date | null;
  processingToken: string;
  processingExpiresAt: Date;
  publishedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
};

@Injectable()
export class OutboxService {
  private readonly logger = new Logger(OutboxService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Inserts a pending outbox row. Pass the active transaction client so the write commits with the business data. */
  async insert(input: OutboxInsertInput, tx?: Prisma.TransactionClient): Promise<OutboxEvent> {
    const client = tx ?? this.prisma;
    const event = await client.outboxEvent.create({
      data: {
        eventId: input.eventId,
        eventType: input.eventType,
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        payload: tracedOutboxPayload(input.payload),
        status: OutboxStatus.PENDING,
      },
    });
    this.logger.log(
      `Outbox event created eventId=${event.eventId} eventType=${event.eventType} aggregateId=${event.aggregateId}`,
    );
    return event;
  }

  /** Inserts fulfillment events in the caller's transaction, retaining each event's trace context. */
  async insertMany(inputs: OutboxInsertInput[], tx: Prisma.TransactionClient): Promise<void> {
    for (let offset = 0; offset < inputs.length; offset += 250) {
      const batch = inputs.slice(offset, offset + 250);
      await tx.outboxEvent.createMany({
        data: batch.map((input) => ({
          eventId: input.eventId,
          eventType: input.eventType,
          aggregateType: input.aggregateType,
          aggregateId: input.aggregateId,
          payload: tracedOutboxPayload(input.payload),
          status: OutboxStatus.PENDING,
        })),
      });
      for (const input of batch) {
        this.logger.log(`Outbox event created eventId=${input.eventId} eventType=${input.eventType} aggregateId=${input.aggregateId}`);
      }
    }
  }

  /**
   * Atomically claims eligible PENDING rows with SKIP LOCKED.
   * Increments attempts, assigns a fresh processing token, and starts a finite lease using database time.
   */
  async claimEligible(limit: number, maxAttempts: number, leaseDurationMs: number): Promise<ClaimedOutboxEvent[]> {
    if (limit <= 0) return [];

    const rows = await this.prisma.$transaction((tx) =>
      tx.$queryRaw<ClaimedRow[]>`
        WITH candidates AS (
          SELECT id
          FROM outbox_events
          WHERE status = 'PENDING'::outbox_status
            AND attempts < ${maxAttempts}
            AND (next_retry_at IS NULL OR next_retry_at <= NOW())
          ORDER BY created_at ASC, id ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE outbox_events AS event
        SET
          status = 'PROCESSING'::outbox_status,
          attempts = event.attempts + 1,
          processing_token = gen_random_uuid(),
          processing_expires_at = NOW() + (${leaseDurationMs} * INTERVAL '1 millisecond'),
          updated_at = NOW()
        FROM candidates
        WHERE event.id = candidates.id
        RETURNING
          event.id,
          event.event_id AS "eventId",
          event.event_type AS "eventType",
          event.aggregate_type AS "aggregateType",
          event.aggregate_id AS "aggregateId",
          event.payload,
          event.status,
          event.attempts,
          event.next_retry_at AS "nextRetryAt",
          event.processing_token AS "processingToken",
          event.processing_expires_at AS "processingExpiresAt",
          event.published_at AS "publishedAt",
          event.last_error AS "lastError",
          event.created_at AS "createdAt",
          event.updated_at AS "updatedAt"
      `,
    );

    return rows;
  }

  async hasValidOwnership(id: string, processingToken: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM outbox_events
      WHERE id = ${id}::uuid
        AND status = 'PROCESSING'::outbox_status
        AND processing_token = ${processingToken}::uuid
        AND processing_expires_at > NOW()
    `;
    return rows.length === 1;
  }

  async markPublished(id: string, processingToken: string): Promise<boolean> {
    const updated = await this.prisma.$executeRaw`
      UPDATE outbox_events
      SET
        status = 'PUBLISHED'::outbox_status,
        published_at = NOW(),
        processing_token = NULL,
        processing_expires_at = NULL,
        next_retry_at = NULL,
        last_error = NULL,
        updated_at = NOW()
      WHERE id = ${id}::uuid
        AND status = 'PROCESSING'::outbox_status
        AND processing_token = ${processingToken}::uuid
        AND processing_expires_at > NOW()
    `;
    return updated === 1;
  }

  async scheduleRetry(
    id: string,
    processingToken: string,
    delayMs: number,
    lastError: string,
  ): Promise<boolean> {
    const updated = await this.prisma.$executeRaw`
      UPDATE outbox_events
      SET
        status = 'PENDING'::outbox_status,
        next_retry_at = NOW() + (${delayMs} * INTERVAL '1 millisecond'),
        processing_token = NULL,
        processing_expires_at = NULL,
        last_error = ${lastError},
        updated_at = NOW()
      WHERE id = ${id}::uuid
        AND status = 'PROCESSING'::outbox_status
        AND processing_token = ${processingToken}::uuid
        AND processing_expires_at > NOW()
    `;
    return updated === 1;
  }

  async markFailed(id: string, processingToken: string, lastError: string): Promise<boolean> {
    const updated = await this.prisma.$executeRaw`
      UPDATE outbox_events
      SET
        status = 'FAILED'::outbox_status,
        processing_token = NULL,
        processing_expires_at = NULL,
        next_retry_at = NULL,
        last_error = ${lastError},
        updated_at = NOW()
      WHERE id = ${id}::uuid
        AND status = 'PROCESSING'::outbox_status
        AND processing_token = ${processingToken}::uuid
        AND processing_expires_at > NOW()
    `;
    return updated === 1;
  }

  /** Recovers expired PROCESSING leases without touching records whose leases are still valid. */
  async recoverExpiredLeases(limit: number, maxAttempts: number): Promise<RecoveredOutboxEvent[]> {
    if (limit <= 0) return [];

    return this.prisma.$transaction((tx) =>
      tx.$queryRaw<RecoveredOutboxEvent[]>`
        WITH expired AS (
          SELECT id
          FROM outbox_events
          WHERE status = 'PROCESSING'::outbox_status
            AND processing_expires_at <= NOW()
          ORDER BY processing_expires_at ASC, id ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE outbox_events AS event
        SET
          status = CASE
            WHEN event.attempts >= ${maxAttempts} THEN 'FAILED'::outbox_status
            ELSE 'PENDING'::outbox_status
          END,
          processing_token = NULL,
          processing_expires_at = NULL,
          next_retry_at = CASE
            WHEN event.attempts >= ${maxAttempts} THEN NULL
            ELSE NOW()
          END,
          last_error = CASE
            WHEN event.attempts >= ${maxAttempts} THEN 'Processing lease expired after maximum attempts'
            ELSE 'Processing lease expired; event recovered for retry'
          END,
          updated_at = NOW()
        FROM expired
        WHERE event.id = expired.id
        RETURNING
          event.id,
          event.event_type AS "eventType",
          event.attempts,
          event.status
      `,
    );
  }

  async collectStats(): Promise<OutboxStats> {
    const [pending, processing, failed, published, oldest] = await Promise.all([
      this.prisma.outboxEvent.count({ where: { status: OutboxStatus.PENDING } }),
      this.prisma.outboxEvent.count({ where: { status: OutboxStatus.PROCESSING } }),
      this.prisma.outboxEvent.count({ where: { status: OutboxStatus.FAILED } }),
      this.prisma.outboxEvent.count({ where: { status: OutboxStatus.PUBLISHED } }),
      this.prisma.$queryRaw<Array<{ oldestEligibleAt: Date | null; oldestPendingCreatedAt: Date | null }>>`
        SELECT
          MIN(created_at) FILTER (
            WHERE status = 'PENDING'::outbox_status
              AND (next_retry_at IS NULL OR next_retry_at <= NOW())
          ) AS "oldestEligibleAt",
          MIN(created_at) FILTER (WHERE status = 'PENDING'::outbox_status) AS "oldestPendingCreatedAt"
        FROM outbox_events
      `,
    ]);

    const now = Date.now();
    const oldestEligibleAt = oldest[0]?.oldestEligibleAt;
    const oldestPendingCreatedAt = oldest[0]?.oldestPendingCreatedAt;

    return {
      pending,
      processing,
      failed,
      published,
      oldestEligiblePendingAgeMs: oldestEligibleAt ? Math.max(0, now - oldestEligibleAt.getTime()) : null,
      publicationLagMs: oldestPendingCreatedAt ? Math.max(0, now - oldestPendingCreatedAt.getTime()) : null,
    };
  }
}
