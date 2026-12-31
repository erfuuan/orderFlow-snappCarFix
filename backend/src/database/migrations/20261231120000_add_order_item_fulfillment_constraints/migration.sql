-- Correctness constraints for fulfillment state. Existing rows already satisfy these checks.
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_completed_at_required" CHECK (
    "status" <> 'COMPLETED' OR "completed_at" IS NOT NULL
);

ALTER TABLE "order_items" ADD CONSTRAINT "order_items_retry_pending_next_retry" CHECK (
    "status" <> 'RETRY_PENDING' OR "next_retry_at" IS NOT NULL
);

ALTER TABLE "order_items" ADD CONSTRAINT "order_items_terminal_no_retry" CHECK (
    "status" NOT IN ('COMPLETED', 'FAILED', 'CANCELLED') OR "next_retry_at" IS NULL
);
