-- Payment processing ownership, retry schedule, and bounded reconciliation counter.
ALTER TABLE "payments" ADD COLUMN "processing_token" UUID;
ALTER TABLE "payments" ADD COLUMN "processing_expires_at" TIMESTAMPTZ(6);
ALTER TABLE "payments" ADD COLUMN "next_retry_at" TIMESTAMPTZ(6);
ALTER TABLE "payments" ADD COLUMN "reconciliation_attempts" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "payments_status_processing_expires_at_idx" ON "payments"("status", "processing_expires_at");
CREATE INDEX "payments_status_next_retry_at_idx" ON "payments"("status", "next_retry_at");

ALTER TABLE "payments" ADD CONSTRAINT "payments_reconciliation_attempts_non_negative" CHECK ("reconciliation_attempts" >= 0);

ALTER TABLE "payments" ADD CONSTRAINT "payments_processing_ownership" CHECK (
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

ALTER TABLE "payments" ADD CONSTRAINT "payments_succeeded_requires_paid_at" CHECK (
    "status" <> 'SUCCEEDED' OR "paid_at" IS NOT NULL
);

ALTER TABLE "payments" ADD CONSTRAINT "payments_terminal_clears_retry" CHECK (
    "status" NOT IN ('SUCCEEDED', 'FAILED') OR "next_retry_at" IS NULL
);

ALTER TABLE "payments" ADD CONSTRAINT "payments_retry_only_timeout" CHECK (
    "next_retry_at" IS NULL OR "status" = 'TIMEOUT'
);

-- The provider identity is assigned at order creation and must never change.
CREATE OR REPLACE FUNCTION "payments_reference_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW.reference IS DISTINCT FROM OLD.reference THEN
    RAISE EXCEPTION 'payment reference is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "payments_reference_immutable"
BEFORE UPDATE ON "payments"
FOR EACH ROW
EXECUTE FUNCTION "payments_reference_immutable"();
