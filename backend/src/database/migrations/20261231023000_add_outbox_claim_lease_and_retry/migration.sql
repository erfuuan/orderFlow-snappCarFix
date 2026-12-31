-- Rename the eligibility timestamp to the retry schedule used by the publisher.
ALTER TABLE "outbox_events" RENAME COLUMN "available_at" TO "next_retry_at";
ALTER TABLE "outbox_events" ALTER COLUMN "next_retry_at" DROP DEFAULT;
ALTER TABLE "outbox_events" ALTER COLUMN "next_retry_at" DROP NOT NULL;

-- Existing pending rows stay immediately eligible: a timestamp in the past still satisfies next_retry_at <= NOW().
-- Newly inserted rows leave next_retry_at NULL, which the claim query also treats as eligible.

ALTER TABLE "outbox_events" ADD COLUMN "processing_token" UUID;
ALTER TABLE "outbox_events" ADD COLUMN "processing_expires_at" TIMESTAMPTZ(6);

DROP INDEX IF EXISTS "outbox_events_status_available_at_idx";
CREATE INDEX "outbox_events_status_next_retry_at_idx" ON "outbox_events"("status", "next_retry_at");
CREATE INDEX "outbox_events_status_processing_expires_at_idx" ON "outbox_events"("status", "processing_expires_at");
CREATE INDEX "outbox_events_claim_order_idx" ON "outbox_events"("created_at", "id");

ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_processing_ownership" CHECK (
    (
        "status" = 'PROCESSING'
        AND "processing_token" IS NOT NULL
        AND "processing_expires_at" IS NOT NULL
    )
    OR (
        "status" <> 'PROCESSING'
        AND "processing_token" IS NULL
        AND "processing_expires_at" IS NULL
    )
);
