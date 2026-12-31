import {
  parseFulfillmentMessage,
  PermanentFulfillmentMessageError,
  readRetryCount,
  validateDigitalFulfillmentEnvelope,
  validatePhysicalFulfillmentEnvelope,
  validateSubscriptionFulfillmentEnvelope,
} from './fulfillment-message.js';

const envelope = {
  messageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  eventType: 'DIGITAL_FULFILLMENT_REQUESTED',
  version: 1,
  correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  occurredAt: '2026-12-31T12:00:00.000Z',
  payload: {
    orderId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    orderItemId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  },
};

describe('digital fulfillment messages', () => {
  it('accepts a valid envelope', () => {
    expect(
      validateDigitalFulfillmentEnvelope(envelope, {
        messageId: envelope.messageId,
        correlationId: envelope.correlationId,
      }),
    ).toEqual({ ...envelope, payload: { ...envelope.payload, expectedAttempts: 0 } });
  });

  it('accepts a subscription envelope and preserves expectedAttempts', () => {
    const subscription = {
      ...envelope,
      eventType: 'SUBSCRIPTION_FULFILLMENT_REQUESTED' as const,
      payload: { ...envelope.payload, expectedAttempts: 2 },
    };
    expect(
      validateSubscriptionFulfillmentEnvelope(subscription, {
        messageId: subscription.messageId,
        correlationId: subscription.correlationId,
      }),
    ).toEqual(subscription);
  });

  it('accepts a physical envelope and treats a missing expectedAttempts as generation 0', () => {
    const physical = {
      ...envelope,
      eventType: 'PHYSICAL_FULFILLMENT_REQUESTED' as const,
    };
    expect(
      validatePhysicalFulfillmentEnvelope(physical, {
        messageId: physical.messageId,
        correlationId: physical.correlationId,
      }),
    ).toEqual({ ...physical, payload: { ...physical.payload, expectedAttempts: 0 } });
  });

  it('rejects malformed JSON, versions, types and identifiers', () => {
    expect(() => parseFulfillmentMessage(Buffer.from('{'))).toThrow(PermanentFulfillmentMessageError);
    expect(() => validateDigitalFulfillmentEnvelope({ ...envelope, version: 2 }, {})).toThrow(/version/);
    expect(() => validateDigitalFulfillmentEnvelope({ ...envelope, eventType: 'PAYMENT_REQUESTED' }, {})).toThrow(
      /event type/,
    );
    expect(() =>
      validateDigitalFulfillmentEnvelope({ ...envelope, payload: { ...envelope.payload, orderItemId: 'bad' } }, {}),
    ).toThrow(/orderItemId/);
    expect(() => validateDigitalFulfillmentEnvelope(envelope, { messageId: envelope.payload.orderItemId })).toThrow(
      /messageId/,
    );
  });

  it('rejects an invalid retry header', () => {
    expect(readRetryCount(undefined, 'x-orderflow-retry-count')).toBe(0);
    expect(() => readRetryCount({ 'x-orderflow-retry-count': -1 }, 'x-orderflow-retry-count')).toThrow(/Retry count/);
  });
});
