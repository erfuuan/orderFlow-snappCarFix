-- CreateEnum
CREATE TYPE "order_item_status" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'RETRY_PENDING', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "shipment_status" AS ENUM ('PENDING', 'CREATED', 'SHIPPED', 'DELIVERED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "order_event_type" AS ENUM ('ORDER_CREATED', 'PAYMENT_STARTED', 'PAYMENT_SUCCEEDED', 'PAYMENT_FAILED', 'PAYMENT_TIMEOUT', 'ITEM_PROCESSING_STARTED', 'ITEM_COMPLETED', 'ITEM_FAILED', 'INVENTORY_RESERVED', 'INVENTORY_RELEASED', 'SHIPMENT_CREATED', 'RETRY_SCHEDULED', 'ORDER_COMPLETED', 'ORDER_PARTIALLY_FAILED', 'ORDER_FAILED', 'ORDER_CANCELLED');

-- CreateTable
CREATE TABLE "order_items" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "product_type" "product_type" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price" BIGINT NOT NULL,
    "total_amount" BIGINT NOT NULL,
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

-- CreateIndex
CREATE INDEX "order_items_order_id_status_idx" ON "order_items"("order_id", "status");

-- CreateIndex
CREATE INDEX "order_items_product_id_idx" ON "order_items"("product_id");

-- CreateIndex
CREATE INDEX "order_items_status_next_retry_at_idx" ON "order_items"("status", "next_retry_at");

-- CreateIndex
CREATE INDEX "order_items_status_processing_expires_at_idx" ON "order_items"("status", "processing_expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "order_items_id_order_id_key" ON "order_items"("id", "order_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_order_item_id_key" ON "shipments"("order_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_tracking_code_key" ON "shipments"("tracking_code");

-- CreateIndex
CREATE INDEX "shipments_status_created_at_idx" ON "shipments"("status", "created_at");

-- CreateIndex
CREATE INDEX "order_events_order_id_created_at_idx" ON "order_events"("order_id", "created_at");

-- CreateIndex
CREATE INDEX "order_events_order_item_id_created_at_idx" ON "order_events"("order_item_id", "created_at");

-- CreateIndex
CREATE INDEX "processed_messages_processed_at_idx" ON "processed_messages"("processed_at");

-- CreateIndex
CREATE UNIQUE INDEX "processed_messages_consumer_name_message_id_key" ON "processed_messages"("consumer_name", "message_id");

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

-- CheckConstraints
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
