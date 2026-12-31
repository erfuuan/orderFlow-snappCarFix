-- Cancelled payments are terminal: they must not keep a retry schedule or a paid timestamp.
ALTER TABLE "payments" DROP CONSTRAINT "payments_terminal_clears_retry";
ALTER TABLE "payments" ADD CONSTRAINT "payments_terminal_clears_retry" CHECK (
    "status" NOT IN ('SUCCEEDED', 'FAILED', 'CANCELLED') OR "next_retry_at" IS NULL
);

ALTER TABLE "payments" ADD CONSTRAINT "payments_cancelled_unpaid" CHECK (
    "status" <> 'CANCELLED' OR "paid_at" IS NULL
);
