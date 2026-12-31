import {
  OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED,
  OUTBOX_EVENT_PAYMENT_REQUESTED,
  OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED,
  OUTBOX_EVENT_ROUTING_KEYS,
  OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED,
  OUTBOX_MESSAGE_VERSION,
} from './outbox.constants.js';
import { stripTraceContextFromPayload } from '../observe/tracing/trace-context.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type OutboxPublishEvent = {
  id: string;
  eventType: string;
  payload: unknown;
  createdAt: Date;
};

export type OutboxMessageEnvelope = {
  messageId: string;
  eventType: string;
  version: number;
  correlationId: string;
  occurredAt: string;
  payload: Record<string, unknown>;
};

export class PermanentOutboxError extends Error {
  readonly permanent = true;

  constructor(
    message: string,
    readonly errorCode: string,
  ) {
    super(message);
    this.name = 'PermanentOutboxError';
  }
}

export function routingKeyForEventType(eventType: string): string {
  const routingKey = OUTBOX_EVENT_ROUTING_KEYS[eventType];
  if (!routingKey) {
    throw new PermanentOutboxError(`Unsupported outbox event type: ${eventType}`, 'UNSUPPORTED_EVENT_TYPE');
  }
  return routingKey;
}

export function jsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

export function serializeOutboxMessage(envelope: OutboxMessageEnvelope): Buffer {
  try {
    return Buffer.from(JSON.stringify(envelope, jsonReplacer));
  } catch (error) {
    throw new PermanentOutboxError(
      error instanceof Error ? error.message : 'Failed to serialize outbox message',
      'SERIALIZATION_FAILED',
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireUuid(payload: Record<string, unknown>, field: string): string {
  const value = payload[field];
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new PermanentOutboxError(`Outbox payload is missing a valid ${field}`, 'INVALID_PAYLOAD');
  }
  return value;
}

export function validatePaymentRequestedPayload(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) {
    throw new PermanentOutboxError('Outbox payload must be a JSON object', 'INVALID_PAYLOAD');
  }
  const record = payload;
  requireUuid(record, 'orderId');
  requireUuid(record, 'paymentId');
  return record;
}

export function validateFulfillmentRequestedPayload(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) {
    throw new PermanentOutboxError('Outbox payload must be a JSON object', 'INVALID_PAYLOAD');
  }
  requireUuid(payload, 'orderId');
  requireUuid(payload, 'orderItemId');
  if (payload.expectedAttempts !== undefined && payload.expectedAttempts !== null) {
    const expectedAttempts = payload.expectedAttempts;
    if (typeof expectedAttempts !== 'number' || !Number.isInteger(expectedAttempts) || expectedAttempts < 0 || expectedAttempts > 100) {
      throw new PermanentOutboxError('Outbox payload expectedAttempts is invalid', 'INVALID_PAYLOAD');
    }
  }
  return payload;
}

function isFulfillmentEvent(eventType: string): boolean {
  return (
    eventType === OUTBOX_EVENT_DIGITAL_FULFILLMENT_REQUESTED ||
    eventType === OUTBOX_EVENT_SUBSCRIPTION_FULFILLMENT_REQUESTED ||
    eventType === OUTBOX_EVENT_PHYSICAL_FULFILLMENT_REQUESTED
  );
}

export function buildOutboxEnvelope(event: OutboxPublishEvent): OutboxMessageEnvelope {
  routingKeyForEventType(event.eventType);

  const rawPayload = stripTraceContextFromPayload(event.payload);
  const payload =
    event.eventType === OUTBOX_EVENT_PAYMENT_REQUESTED
      ? validatePaymentRequestedPayload(rawPayload)
      : isFulfillmentEvent(event.eventType)
        ? validateFulfillmentRequestedPayload(rawPayload)
        : isRecord(rawPayload)
          ? rawPayload
          : null;
  if (!payload) {
    throw new PermanentOutboxError('Outbox payload must be a JSON object', 'INVALID_PAYLOAD');
  }

  const correlationId = typeof payload.orderId === 'string' ? payload.orderId : undefined;
  if (!correlationId || !UUID_PATTERN.test(correlationId)) {
    throw new PermanentOutboxError('Outbox payload is missing a valid orderId', 'INVALID_PAYLOAD');
  }

  return {
    messageId: event.id,
    eventType: event.eventType,
    version: OUTBOX_MESSAGE_VERSION,
    correlationId,
    occurredAt: event.createdAt.toISOString(),
    payload,
  };
}
