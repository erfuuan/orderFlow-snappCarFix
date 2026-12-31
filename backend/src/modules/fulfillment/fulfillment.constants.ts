export const DIGITAL_FULFILLMENT_CONSUMER_NAME = 'digital-fulfillment-consumer';
export const SUBSCRIPTION_FULFILLMENT_CONSUMER_NAME = 'subscription-fulfillment-consumer';

export const FULFILLMENT_RETRY_COUNT_HEADER = 'x-orderflow-retry-count';
export const FULFILLMENT_FAILURE_CLASS_HEADER = 'x-orderflow-failure-class';
export const FULFILLMENT_FAILURE_AT_HEADER = 'x-orderflow-failed-at';
export const FULFILLMENT_ORIGINAL_ROUTING_KEY_HEADER = 'x-orderflow-original-routing-key';
export const FULFILLMENT_ORIGINAL_EXCHANGE_HEADER = 'x-orderflow-original-exchange';

export const ORDERFLOW_FULFILLMENT_DIGITAL_RETRY_QUEUE = 'orderflow.fulfillment.digital.retry';
export const ORDERFLOW_FULFILLMENT_DIGITAL_DLQ = 'orderflow.fulfillment.digital.dlq';
export const FULFILLMENT_DIGITAL_RETRY_ROUTING_KEY = 'fulfillment.digital.retry';
export const FULFILLMENT_DIGITAL_DEAD_ROUTING_KEY = 'fulfillment.digital.dead';

export const ORDERFLOW_FULFILLMENT_SUBSCRIPTION_RETRY_QUEUE = 'orderflow.fulfillment.subscription.retry';
export const ORDERFLOW_FULFILLMENT_SUBSCRIPTION_DLQ = 'orderflow.fulfillment.subscription.dlq';
export const FULFILLMENT_SUBSCRIPTION_RETRY_ROUTING_KEY = 'fulfillment.subscription.retry';
export const FULFILLMENT_SUBSCRIPTION_DEAD_ROUTING_KEY = 'fulfillment.subscription.dead';

export const FULFILLMENT_RECOVERY_CRON_NAME = 'FULFILLMENT_RECOVERY';
export const FULFILLMENT_FAILURE_REASON_MAX_LENGTH = 500;
export const FULFILLMENT_LOCK_KEY_PREFIX = 'orderflow:lock:fulfillment:';

export const FULFILLMENT_IMPLEMENTED_PRODUCT_TYPES = ['DIGITAL', 'SUBSCRIPTION'] as const;
export const FULFILLMENT_RECOVERABLE_PRODUCT_TYPES = FULFILLMENT_IMPLEMENTED_PRODUCT_TYPES;
