-- Initial OrderFlow schema. Consolidates the final structure of the 14 original migrations.
-- CHECK constraints, the outbox claim index, and the payment reference trigger are preserved from custom SQL.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "product_type" AS ENUM ('DIGITAL', 'SUBSCRIPTION', 'PHYSICAL');

-- CreateEnum
CREATE TYPE "product_status" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "order_status" AS ENUM ('PENDING', 'PAYMENT_PROCESSING', 'PAID', 'PROCESSING', 'COMPLETED', 'PARTIALLY_FAILED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "payment_status" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'TIMEOUT', 'CANCELLED');

-- CreateEnum
CREATE TYPE "order_item_status" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'RETRY_PENDING', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "shipment_status" AS ENUM ('PENDING', 'CREATED', 'SHIPPED', 'DELIVERED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "order_event_type" AS ENUM ('ORDER_CREATED', 'PAYMENT_STARTED', 'PAYMENT_SUCCEEDED', 'PAYMENT_FAILED', 'PAYMENT_TIMEOUT', 'ITEM_PROCESSING_STARTED', 'ITEM_COMPLETED', 'ITEM_FAILED', 'INVENTORY_RESERVED', 'INVENTORY_RELEASED', 'SHIPMENT_CREATED', 'RETRY_SCHEDULED', 'ORDER_COMPLETED', 'ORDER_PARTIALLY_FAILED', 'ORDER_FAILED', 'ORDER_CANCELLED');

-- CreateEnum
CREATE TYPE "reservation_status" AS ENUM ('RESERVED', 'CONFIRMED', 'RELEASED');

-- CreateEnum
CREATE TYPE "entitlement_status" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "subscription_status" AS ENUM ('ACTIVE', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "outbox_status" AS ENUM ('PENDING', 'PROCESSING', 'PUBLISHED', 'FAILED');

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "first_name" VARCHAR(255) NOT NULL,
    "last_name" VARCHAR(255) NOT NULL,
    "phone" VARCHAR(32),
    "password_hash" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "type" "product_type" NOT NULL,
    "price" BIGINT NOT NULL,
    "subscription_duration_days" INTEGER,
    "metadata" JSONB,
    "status" "product_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "status" "order_status" NOT NULL DEFAULT 'PENDING',
    "total_amount" BIGINT NOT NULL,
    "idempotency_key" VARCHAR(255) NOT NULL,
    "request_hash" VARCHAR(64) NOT NULL,
    "failure_reason" TEXT,
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "status" "payment_status" NOT NULL DEFAULT 'PENDING',
    "reference" VARCHAR(255) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "reconciliation_attempts" INTEGER NOT NULL DEFAULT 0,
    "failure_reason" TEXT,
    "paid_at" TIMESTAMPTZ(6),
    "processing_token" UUID,
    "processing_expires_at" TIMESTAMPTZ(6),
    "next_retry_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "product_type" "product_type" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price" BIGINT NOT NULL,
    "total_amount" BIGINT NOT NULL,
    "subscription_duration_days" INTEGER,
    "status" "order_item_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "processing_token" UUID,
    "processing_expires_at" TIMESTAMPTZ(6),
    "next_retry_at" TIMESTAMPTZ(6),
    "failure_reason" TEXT,
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipments" (
    "id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "tracking_code" VARCHAR(255),
    "status" "shipment_status" NOT NULL DEFAULT 'PENDING',
    "failure_reason" TEXT,
    "shipped_at" TIMESTAMPTZ(6),
    "delivered_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_events" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "order_item_id" UUID,
    "event_type" "order_event_type" NOT NULL,
    "previous_status" VARCHAR(100),
    "new_status" VARCHAR(100),
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_messages" (
    "id" UUID NOT NULL,
    "message_id" VARCHAR(255) NOT NULL,
    "consumer_name" VARCHAR(100) NOT NULL,
    "processed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventories" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "available_quantity" INTEGER NOT NULL DEFAULT 0,
    "reserved_quantity" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_reservations" (
    "id" UUID NOT NULL,
    "inventory_id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "status" "reservation_status" NOT NULL DEFAULT 'RESERVED',
    "reserved_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmed_at" TIMESTAMPTZ(6),
    "released_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "digital_entitlements" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "status" "entitlement_status" NOT NULL DEFAULT 'ACTIVE',
    "granted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "digital_entitlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "status" "subscription_status" NOT NULL DEFAULT 'ACTIVE',
    "starts_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_activations" (
    "id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "duration_days" INTEGER NOT NULL,
    "previous_expires_at" TIMESTAMPTZ(6),
    "new_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_activations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "event_type" VARCHAR(100) NOT NULL,
    "aggregate_type" VARCHAR(50) NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "outbox_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_retry_at" TIMESTAMPTZ(6),
    "processing_token" UUID,
    "processing_expires_at" TIMESTAMPTZ(6),
    "published_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "customers_phone_key" ON "customers"("phone");

-- CreateIndex
CREATE INDEX "customers_created_at_idx" ON "customers"("created_at");

-- CreateIndex
CREATE INDEX "products_type_status_idx" ON "products"("type", "status");

-- CreateIndex
CREATE INDEX "products_created_at_id_idx" ON "products"("created_at", "id");

-- CreateIndex
CREATE INDEX "orders_created_at_idx" ON "orders"("created_at");

-- CreateIndex
CREATE INDEX "orders_customer_id_created_at_idx" ON "orders"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "orders_status_created_at_idx" ON "orders"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "orders_customer_id_idempotency_key_key" ON "orders"("customer_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "payments_order_id_key" ON "payments"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_reference_key" ON "payments"("reference");

-- CreateIndex
CREATE INDEX "payments_status_paid_at_idx" ON "payments"("status", "paid_at");

-- CreateIndex
CREATE INDEX "payments_status_updated_at_idx" ON "payments"("status", "updated_at");

-- CreateIndex
CREATE INDEX "payments_status_processing_expires_at_idx" ON "payments"("status", "processing_expires_at");

-- CreateIndex
CREATE INDEX "payments_status_next_retry_at_idx" ON "payments"("status", "next_retry_at");

-- CreateIndex
CREATE INDEX "payments_created_at_id_idx" ON "payments"("created_at", "id");

-- CreateIndex
CREATE INDEX "payments_status_created_at_idx" ON "payments"("status", "created_at");

-- CreateIndex
CREATE INDEX "order_items_order_id_status_idx" ON "order_items"("order_id", "status");

-- CreateIndex
CREATE INDEX "order_items_product_id_idx" ON "order_items"("product_id");

-- CreateIndex
CREATE INDEX "order_items_status_next_retry_at_idx" ON "order_items"("status", "next_retry_at");

-- CreateIndex
CREATE INDEX "order_items_status_processing_expires_at_idx" ON "order_items"("status", "processing_expires_at");

-- CreateIndex
CREATE INDEX "order_items_status_updated_at_idx" ON "order_items"("status", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "order_items_id_order_id_key" ON "order_items"("id", "order_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_order_item_id_key" ON "shipments"("order_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_tracking_code_key" ON "shipments"("tracking_code");

-- CreateIndex
CREATE INDEX "shipments_status_created_at_idx" ON "shipments"("status", "created_at");

-- CreateIndex
CREATE INDEX "shipments_created_at_id_idx" ON "shipments"("created_at", "id");

-- CreateIndex
CREATE INDEX "order_events_order_id_created_at_idx" ON "order_events"("order_id", "created_at");

-- CreateIndex
CREATE INDEX "order_events_order_item_id_created_at_idx" ON "order_events"("order_item_id", "created_at");

-- CreateIndex
CREATE INDEX "processed_messages_processed_at_idx" ON "processed_messages"("processed_at");

-- CreateIndex
CREATE UNIQUE INDEX "processed_messages_consumer_name_message_id_key" ON "processed_messages"("consumer_name", "message_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventories_product_id_key" ON "inventories"("product_id");

-- CreateIndex
CREATE INDEX "inventories_updated_at_id_idx" ON "inventories"("updated_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_reservations_order_item_id_key" ON "inventory_reservations"("order_item_id");

-- CreateIndex
CREATE INDEX "inventory_reservations_inventory_id_status_idx" ON "inventory_reservations"("inventory_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "digital_entitlements_order_item_id_key" ON "digital_entitlements"("order_item_id");

-- CreateIndex
CREATE INDEX "digital_entitlements_customer_id_product_id_idx" ON "digital_entitlements"("customer_id", "product_id");

-- CreateIndex
CREATE INDEX "digital_entitlements_customer_id_status_idx" ON "digital_entitlements"("customer_id", "status");

-- CreateIndex
CREATE INDEX "digital_entitlements_granted_at_id_idx" ON "digital_entitlements"("granted_at", "id");

-- CreateIndex
CREATE INDEX "subscriptions_customer_id_status_idx" ON "subscriptions"("customer_id", "status");

-- CreateIndex
CREATE INDEX "subscriptions_status_expires_at_idx" ON "subscriptions"("status", "expires_at");

-- CreateIndex
CREATE INDEX "subscriptions_product_id_idx" ON "subscriptions"("product_id");

-- CreateIndex
CREATE INDEX "subscriptions_created_at_id_idx" ON "subscriptions"("created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_customer_id_product_id_key" ON "subscriptions"("customer_id", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_activations_order_item_id_key" ON "subscription_activations"("order_item_id");

-- CreateIndex
CREATE INDEX "subscription_activations_subscription_id_created_at_idx" ON "subscription_activations"("subscription_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_event_id_key" ON "outbox_events"("event_id");

-- CreateIndex
CREATE INDEX "outbox_events_status_next_retry_at_idx" ON "outbox_events"("status", "next_retry_at");

-- CreateIndex
CREATE INDEX "outbox_events_status_processing_expires_at_idx" ON "outbox_events"("status", "processing_expires_at");

-- CreateIndex
CREATE INDEX "outbox_events_aggregate_id_event_type_status_idx" ON "outbox_events"("aggregate_id", "event_type", "status");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_item_id_order_id_fkey" FOREIGN KEY ("order_item_id", "order_id") REFERENCES "order_items"("id", "order_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_inventory_id_fkey" FOREIGN KEY ("inventory_id") REFERENCES "inventories"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "digital_entitlements" ADD CONSTRAINT "digital_entitlements_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "digital_entitlements" ADD CONSTRAINT "digital_entitlements_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "digital_entitlements" ADD CONSTRAINT "digital_entitlements_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "subscription_activations" ADD CONSTRAINT "subscription_activations_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "subscription_activations" ADD CONSTRAINT "subscription_activations_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Custom index used to claim outbox events in creation order.
CREATE INDEX "outbox_events_claim_order_idx" ON "outbox_events"("created_at", "id");

-- Database-level business invariants from the original migration chain.
ALTER TABLE "products" ADD CONSTRAINT "products_price_non_negative" CHECK ("price" >= 0);
ALTER TABLE "products" ADD CONSTRAINT "products_subscription_duration_positive" CHECK ("subscription_duration_days" IS NULL OR "subscription_duration_days" > 0);
ALTER TABLE "products" ADD CONSTRAINT "products_subscription_requires_duration" CHECK ("type" <> 'SUBSCRIPTION' OR ("subscription_duration_days" IS NOT NULL AND "subscription_duration_days" > 0));
ALTER TABLE "orders" ADD CONSTRAINT "orders_total_amount_non_negative" CHECK ("total_amount" >= 0);
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_non_negative" CHECK ("amount" >= 0);
ALTER TABLE "payments" ADD CONSTRAINT "payments_attempts_non_negative" CHECK ("attempts" >= 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_unit_price_non_negative" CHECK ("unit_price" >= 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_total_amount_non_negative" CHECK ("total_amount" >= 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_total_amount_matches" CHECK ("total_amount" = "unit_price" * "quantity");
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_attempts_non_negative" CHECK ("attempts" >= 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_max_attempts_positive" CHECK ("max_attempts" > 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_attempts_lte_max_attempts" CHECK ("attempts" <= "max_attempts");
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_processing_ownership" CHECK (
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
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_available_quantity_non_negative" CHECK ("available_quantity" >= 0);
ALTER TABLE "inventories" ADD CONSTRAINT "inventories_reserved_quantity_non_negative" CHECK ("reserved_quantity" >= 0);
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_expires_after_starts" CHECK ("expires_at" > "starts_at");
ALTER TABLE "subscription_activations" ADD CONSTRAINT "subscription_activations_duration_days_positive" CHECK ("duration_days" > 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_subscription_duration_positive" CHECK ("subscription_duration_days" IS NULL OR "subscription_duration_days" > 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_subscription_requires_duration" CHECK ("product_type" <> 'SUBSCRIPTION' OR ("subscription_duration_days" IS NOT NULL AND "subscription_duration_days" > 0));
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_attempts_non_negative" CHECK ("attempts" >= 0);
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
    "status" NOT IN ('SUCCEEDED', 'FAILED', 'CANCELLED') OR "next_retry_at" IS NULL
);
ALTER TABLE "payments" ADD CONSTRAINT "payments_retry_only_timeout" CHECK (
    "next_retry_at" IS NULL OR "status" = 'TIMEOUT'
);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_completed_at_required" CHECK (
    "status" <> 'COMPLETED' OR "completed_at" IS NOT NULL
);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_retry_pending_next_retry" CHECK (
    "status" <> 'RETRY_PENDING' OR "next_retry_at" IS NOT NULL
);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_terminal_no_retry" CHECK (
    "status" NOT IN ('COMPLETED', 'FAILED', 'CANCELLED') OR "next_retry_at" IS NULL
);
ALTER TABLE "payments" ADD CONSTRAINT "payments_cancelled_unpaid" CHECK (
    "status" <> 'CANCELLED' OR "paid_at" IS NULL
);
ALTER TABLE "customers" ADD CONSTRAINT "customers_first_name_not_blank" CHECK (length(btrim("first_name")) > 0);
ALTER TABLE "customers" ADD CONSTRAINT "customers_last_name_not_blank" CHECK (length(btrim("last_name")) > 0);

-- Payment provider reference is immutable once assigned.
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
