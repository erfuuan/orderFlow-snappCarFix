import {
  OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED,
  OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED,
  OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED,
  OUTBOX_MESSAGE_VERSION,
} from '../../infrastructure/outbox/outbox.constants.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type FulfillmentEventType =
  | typeof OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED
  | typeof OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED
  | typeof OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED;

export type FulfillmentEnvelope = {
  messageId: string;
  eventType: FulfillmentEventType;
  version: number;
  correlationId: string;
  occurredAt: string;
  payload: {
    orderId: string;
    orderItemId: string;
    expectedAttempts?: number;
  };
};

export type DigitalFulfillmentEnvelope = FulfillmentEnvelope & {
  eventType: typeof OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED;
};

export type SubscriptionFulfillmentEnvelope = FulfillmentEnvelope & {
  eventType: typeof OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED;
};

export type PhysicalFulfillmentEnvelope = FulfillmentEnvelope & {
  eventType: typeof OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED;
};

export class PermanentFulfillmentMessageError extends Error {
  readonly permanent = true;

  constructor(
    message: string,
    readonly errorCode: string,
  ) {
    super(message);
    this.name = 'PermanentFulfillmentMessageError';
  }
}

export function parseFulfillmentMessage(content: Buffer): unknown {
  try {
    return JSON.parse(content.toString('utf8')) as unknown;
  } catch {
    throw new PermanentFulfillmentMessageError('Fulfillment message is not valid JSON', 'MALFORMED_JSON');
  }
}

export function validateDigitalFulfillmentEnvelope(
  value: unknown,
  properties: { messageId?: string; correlationId?: string },
): DigitalFulfillmentEnvelope {
  const envelope = validateFulfillmentEnvelope(value, properties, OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED);
  if (envelope.eventType !== OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED) {
    throw new PermanentFulfillmentMessageError('Unsupported fulfillment event type', 'UNSUPPORTED_EVENT_TYPE');
  }
  return { ...envelope, eventType: OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED };
}

export function validateSubscriptionFulfillmentEnvelope(
  value: unknown,
  properties: { messageId?: string; correlationId?: string },
): SubscriptionFulfillmentEnvelope {
  const envelope = validateFulfillmentEnvelope(value, properties, OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED);
  if (envelope.eventType !== OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED) {
    throw new PermanentFulfillmentMessageError('Unsupported fulfillment event type', 'UNSUPPORTED_EVENT_TYPE');
  }
  return { ...envelope, eventType: OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED };
}

export function validatePhysicalFulfillmentEnvelope(
  value: unknown,
  properties: { messageId?: string; correlationId?: string },
): PhysicalFulfillmentEnvelope {
  const envelope = validateFulfillmentEnvelope(value, properties, OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED);
  if (envelope.eventType !== OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED) {
    throw new PermanentFulfillmentMessageError('Unsupported fulfillment event type', 'UNSUPPORTED_EVENT_TYPE');
  }
  return { ...envelope, eventType: OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED };
}

export function resolveExpectedAttempts(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) {
    throw new PermanentFulfillmentMessageError('Fulfillment payload expectedAttempts is invalid', 'INVALID_PAYLOAD');
  }
  return value;
}

export function readRetryCount(headers: object | undefined, headerName: string): number {
  const raw = headers ? Reflect.get(headers, headerName) : undefined;
  if (raw === undefined || raw === null) return 0;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    throw new PermanentFulfillmentMessageError('Retry count header is invalid', 'INVALID_RETRY_HEADER');
  }
  return value;
}

function validateFulfillmentEnvelope(
  value: unknown,
  properties: { messageId?: string; correlationId?: string },
  expectedEventType: FulfillmentEventType,
): FulfillmentEnvelope {
  if (!isRecord(value)) {
    throw new PermanentFulfillmentMessageError('Fulfillment envelope must be a JSON object', 'INVALID_ENVELOPE');
  }
  if (value.eventType !== expectedEventType) {
    throw new PermanentFulfillmentMessageError('Unsupported fulfillment event type', 'UNSUPPORTED_EVENT_TYPE');
  }
  if (value.version !== OUTBOX_MESSAGE_VERSION) {
    throw new PermanentFulfillmentMessageError('Unsupported fulfillment message version', 'UNSUPPORTED_VERSION');
  }
  const messageId = requireUuid(value.messageId, 'messageId');
  const correlationId = requireUuid(value.correlationId, 'correlationId');
  if (typeof value.occurredAt !== 'string' || Number.isNaN(Date.parse(value.occurredAt))) {
    throw new PermanentFulfillmentMessageError('Fulfillment envelope is missing a valid occurredAt', 'INVALID_ENVELOPE');
  }
  if (!isRecord(value.payload)) {
    throw new PermanentFulfillmentMessageError('Fulfillment payload must be a JSON object', 'INVALID_PAYLOAD');
  }
  const orderId = requireUuid(value.payload.orderId, 'orderId');
  const orderItemId = requireUuid(value.payload.orderItemId, 'orderItemId');
  const expectedAttempts = resolveExpectedAttempts(value.payload.expectedAttempts);
  if (properties.messageId && properties.messageId !== messageId) {
    throw new PermanentFulfillmentMessageError('AMQP messageId does not match the envelope', 'MESSAGE_ID_MISMATCH');
  }
  if (properties.correlationId && properties.correlationId !== correlationId) {
    throw new PermanentFulfillmentMessageError('AMQP correlationId does not match the envelope', 'CORRELATION_ID_MISMATCH');
  }
  if (correlationId !== orderId) {
    throw new PermanentFulfillmentMessageError('correlationId must match payload.orderId', 'CORRELATION_ID_MISMATCH');
  }
  return {
    messageId,
    eventType: expectedEventType,
    version: OUTBOX_MESSAGE_VERSION,
    correlationId,
    occurredAt: value.occurredAt,
    payload: { orderId, orderItemId, expectedAttempts },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new PermanentFulfillmentMessageError(`Fulfillment envelope is missing a valid ${field}`, 'INVALID_ENVELOPE');
  }
  return value;
}
