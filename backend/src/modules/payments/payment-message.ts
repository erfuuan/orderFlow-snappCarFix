import {
  OUTBOX_EVENT_PAYMENT_REQUESTED,
  OUTBOX_MESSAGE_VERSION,
} from '../../infrastructure/outbox/outbox.constants.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type PaymentRequestedEnvelope = {
  messageId: string;
  eventType: typeof OUTBOX_EVENT_PAYMENT_REQUESTED;
  version: number;
  correlationId: string;
  occurredAt: string;
  payload: {
    orderId: string;
    paymentId: string;
  };
};

export class PermanentPaymentMessageError extends Error {
  readonly permanent = true;

  constructor(
    message: string,
    readonly errorCode: string,
  ) {
    super(message);
    this.name = 'PermanentPaymentMessageError';
  }
}

export function parsePaymentMessage(content: Buffer): unknown {
  try {
    return JSON.parse(content.toString('utf8')) as unknown;
  } catch {
    throw new PermanentPaymentMessageError('Payment message is not valid JSON', 'MALFORMED_JSON');
  }
}

export function validatePaymentEnvelope(
  value: unknown,
  properties: { messageId?: string; correlationId?: string },
): PaymentRequestedEnvelope {
  if (!isRecord(value)) {
    throw new PermanentPaymentMessageError('Payment envelope must be a JSON object', 'INVALID_ENVELOPE');
  }
  if (value.eventType !== OUTBOX_EVENT_PAYMENT_REQUESTED) {
    throw new PermanentPaymentMessageError('Unsupported payment event type', 'UNSUPPORTED_EVENT_TYPE');
  }
  if (value.version !== OUTBOX_MESSAGE_VERSION) {
    throw new PermanentPaymentMessageError('Unsupported payment message version', 'UNSUPPORTED_VERSION');
  }
  const messageId = requireUuid(value.messageId, 'messageId');
  const correlationId = requireUuid(value.correlationId, 'correlationId');
  if (typeof value.occurredAt !== 'string' || Number.isNaN(Date.parse(value.occurredAt))) {
    throw new PermanentPaymentMessageError('Payment envelope is missing a valid occurredAt', 'INVALID_ENVELOPE');
  }
  if (!isRecord(value.payload)) {
    throw new PermanentPaymentMessageError('Payment payload must be a JSON object', 'INVALID_PAYLOAD');
  }
  const orderId = requireUuid(value.payload.orderId, 'orderId');
  const paymentId = requireUuid(value.payload.paymentId, 'paymentId');
  if (properties.messageId && properties.messageId !== messageId) {
    throw new PermanentPaymentMessageError('AMQP messageId does not match the envelope', 'MESSAGE_ID_MISMATCH');
  }
  if (properties.correlationId && properties.correlationId !== correlationId) {
    throw new PermanentPaymentMessageError('AMQP correlationId does not match the envelope', 'CORRELATION_ID_MISMATCH');
  }
  if (correlationId !== orderId) {
    throw new PermanentPaymentMessageError('correlationId must match payload.orderId', 'CORRELATION_ID_MISMATCH');
  }
  return {
    messageId,
    eventType: OUTBOX_EVENT_PAYMENT_REQUESTED,
    version: OUTBOX_MESSAGE_VERSION,
    correlationId,
    occurredAt: value.occurredAt,
    payload: { orderId, paymentId },
  };
}

export function readRetryCount(headers: object | undefined, headerName: string): number {
  const raw = headers ? Reflect.get(headers, headerName) : undefined;
  if (raw === undefined || raw === null) return 0;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    throw new PermanentPaymentMessageError('Retry count header is invalid', 'INVALID_RETRY_HEADER');
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new PermanentPaymentMessageError(`Payment envelope is missing a valid ${field}`, 'INVALID_ENVELOPE');
  }
  return value;
}
