export const TRACER_NAME = 'orderflow';
export const SERVICE_VERSION = '0.1.0';

export const TRACEPARENT_HEADER = 'traceparent';
export const TRACESTATE_HEADER = 'tracestate';
export const TRACE_CONTEXT_PAYLOAD_KEY = 'traceContext';

export const SPAN_ORDER_CREATE = 'order.create';
export const SPAN_ORDER_IDEMPOTENCY = 'order.idempotency.check';
export const SPAN_ORDER_VALIDATE = 'order.validate';
export const SPAN_ORDER_PERSIST = 'order.persist';
export const SPAN_ORDER_CANCEL = 'order.cancel';
export const SPAN_ORDER_RETRY_MANUAL = 'order.retry.manual';
export const SPAN_ORDER_FINALIZE = 'order.finalize';

export const SPAN_OUTBOX_PUBLISH = 'outbox.publish';

export const SPAN_PAYMENT_PROCESS = 'payment.process';
export const SPAN_PAYMENT_CLAIM = 'payment.claim';
export const SPAN_PAYMENT_CHARGE = 'payment.provider.charge';
export const SPAN_PAYMENT_FINALIZE = 'payment.finalize';
export const SPAN_PAYMENT_RECONCILE = 'payment.reconcile';
export const SPAN_PAYMENT_INQUIRY = 'payment.provider.inquiry';

export const SPAN_FULFILLMENT_CLAIM = 'fulfillment.claim';
export const SPAN_FULFILLMENT_FINALIZE = 'fulfillment.finalize';
export const SPAN_DIGITAL_PROCESS = 'fulfillment.digital.process';
export const SPAN_DIGITAL_ENTITLEMENT = 'digital.entitlement.create';
export const SPAN_SUBSCRIPTION_PROCESS = 'fulfillment.subscription.process';
export const SPAN_SUBSCRIPTION_ACTIVATE = 'subscription.activate_or_extend';
export const SPAN_PHYSICAL_PROCESS = 'fulfillment.physical.process';
export const SPAN_INVENTORY_RESERVE = 'inventory.reserve';
export const SPAN_SHIPMENT_CREATE = 'shipment.create';
export const SPAN_INVENTORY_CONFIRM = 'inventory.confirm';

export const SPAN_RECOVERY_PAYMENT = 'recovery.payment.run';
export const SPAN_RECOVERY_FULFILLMENT = 'recovery.fulfillment.run';
export const SPAN_RECOVERY_OUTBOX = 'recovery.outbox.run';

export const WORKER_ROLE_ATTRIBUTE = 'orderflow.worker.role';

export const DEFAULT_OTLP_TRACES_ENDPOINT = 'http://127.0.0.1:4318/v1/traces';
export const DEFAULT_OTLP_TIMEOUT_MS = 5000;
export const DEFAULT_BSP_MAX_QUEUE_SIZE = 2048;
export const DEFAULT_BSP_MAX_EXPORT_BATCH_SIZE = 512;
export const DEFAULT_BSP_SCHEDULE_DELAY_MS = 1000;
export const DEFAULT_BSP_EXPORT_TIMEOUT_MS = 5000;

export const SENSITIVE_QUERY_PARAMS = [
  'password',
  'otp',
  'token',
  'access_token',
  'refresh_token',
  'authorization',
  'phone',
  'email',
  'jwt',
];
