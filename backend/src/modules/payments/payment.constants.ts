export const PAYMENT_CONSUMER_NAME = 'payment-consumer';

export const PAYMENT_RETRY_COUNT_HEADER = 'x-orderflow-retry-count';
export const PAYMENT_FAILURE_CLASS_HEADER = 'x-orderflow-failure-class';
export const PAYMENT_FAILURE_AT_HEADER = 'x-orderflow-failed-at';
export const PAYMENT_ORIGINAL_ROUTING_KEY_HEADER = 'x-orderflow-original-routing-key';
export const PAYMENT_ORIGINAL_EXCHANGE_HEADER = 'x-orderflow-original-exchange';

export const ORDERFLOW_RETRY_EXCHANGE = 'orderflow.retry';
export const ORDERFLOW_DLX_EXCHANGE = 'orderflow.dlx';
export const ORDERFLOW_PAYMENT_RETRY_QUEUE = 'orderflow.payment.retry';
export const ORDERFLOW_PAYMENT_DLQ = 'orderflow.payment.dlq';
export const PAYMENT_RETRY_ROUTING_KEY = 'payment.retry';
export const PAYMENT_DEAD_ROUTING_KEY = 'payment.dead';

export const ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE = 'orderflow.fulfillment.digital';
export const ORDERFLOW_FULFILLMENT_SUBSCRIPTION_QUEUE = 'orderflow.fulfillment.subscription';
export const ORDERFLOW_FULFILLMENT_PHYSICAL_QUEUE = 'orderflow.fulfillment.physical';
export const FULFILLMENT_DIGITAL_ROUTING_KEY = 'fulfillment.digital.requested';
export const FULFILLMENT_SUBSCRIPTION_ROUTING_KEY = 'fulfillment.subscription.requested';
export const FULFILLMENT_PHYSICAL_ROUTING_KEY = 'fulfillment.physical.requested';

export const OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED = 'DIGITAL_FULFILLMENT_REQUESTED';
export const OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED = 'SUBSCRIPTION_FULFILLMENT_REQUESTED';
export const OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED = 'PHYSICAL_FULFILLMENT_REQUESTED';
export const OUTBOX_AGGREGATE_ORDER_ITEM = 'order_item';

export const PAYMENT_RECOVERY_CRON_NAME = 'PAYMENT_RECOVERY';
export const PAYMENT_FAILURE_REASON_MAX_LENGTH = 500;
export const PAYMENT_LOCK_KEY_PREFIX = 'orderflow:lock:payment:';

export const FULFILLMENT_EVENT_BY_PRODUCT_TYPE = {
  DIGITAL: OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED,
  SUBSCRIPTION: OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED,
  PHYSICAL: OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED,
} as const;
