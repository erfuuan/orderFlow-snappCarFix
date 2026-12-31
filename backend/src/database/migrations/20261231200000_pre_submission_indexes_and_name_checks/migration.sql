-- List queries sort by created_at/updated_at/granted_at plus id. These indexes match those ORDER BY clauses.
CREATE INDEX "payments_created_at_id_idx" ON "payments"("created_at", "id");
CREATE INDEX "products_created_at_id_idx" ON "products"("created_at", "id");
CREATE INDEX "inventories_updated_at_id_idx" ON "inventories"("updated_at", "id");
CREATE INDEX "digital_entitlements_granted_at_id_idx" ON "digital_entitlements"("granted_at", "id");
CREATE INDEX "subscriptions_created_at_id_idx" ON "subscriptions"("created_at", "id");
CREATE INDEX "shipments_created_at_id_idx" ON "shipments"("created_at", "id");

-- Payment recovery lists stale PENDING rows by status and created_at.
CREATE INDEX "payments_status_created_at_idx" ON "payments"("status", "created_at");

-- Fulfillment recovery lists stale PENDING items by status and updated_at.
CREATE INDEX "order_items_status_updated_at_idx" ON "order_items"("status", "updated_at");

-- Stale PENDING recovery counts and skips unpublished fulfillment outbox events by aggregate.
CREATE INDEX "outbox_events_aggregate_id_event_type_status_idx" ON "outbox_events"("aggregate_id", "event_type", "status");

-- Demonstration customer names must stay non-blank after signup and seed.
ALTER TABLE "customers" ADD CONSTRAINT "customers_first_name_not_blank" CHECK (length(btrim("first_name")) > 0);
ALTER TABLE "customers" ADD CONSTRAINT "customers_last_name_not_blank" CHECK (length(btrim("last_name")) > 0);
