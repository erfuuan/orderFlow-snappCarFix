import {
  buildOutboxEnvelope,
  routingKeyForEventType,
  serializeOutboxMessage,
  validatePaymentRequestedPayload,
} from './outbox-message.js';

const event = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  eventType: 'PAYMENT_REQUESTED',
  createdAt: new Date('2026-12-31T12:00:00.000Z'),
  payload: {
    eventId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    orderId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    paymentId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    paymentReference: 'pay_cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    customerId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    amount: '100000',
  },
};

describe('outbox message', () => {
  it('maps PAYMENT_REQUESTED to the payment routing key', () => {
    expect(routingKeyForEventType('PAYMENT_REQUESTED')).toBe('payment.requested');
  });

  it('rejects unsupported event types', () => {
    expect(() => routingKeyForEventType('ORDER_CREATED')).toThrow(/Unsupported outbox event type/);
  });

  it('maps fulfillment events to their routing keys', () => {
    expect(routingKeyForEventType('DIGITAL_FULFILLMENT_REQUESTED')).toBe('fulfillment.digital.requested');
    expect(routingKeyForEventType('SUBSCRIPTION_FULFILLMENT_REQUESTED')).toBe('fulfillment.subscription.requested');
    expect(routingKeyForEventType('PHYSICAL_FULFILLMENT_REQUESTED')).toBe('fulfillment.physical.requested');
  });

  it('requires orderId and orderItemId on fulfillment payloads', () => {
    const fulfillment = {
      id: event.id,
      eventType: 'DIGITAL_FULFILLMENT_REQUESTED',
      createdAt: event.createdAt,
      payload: {
        orderId: event.payload.orderId,
        orderItemId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      },
    };
    expect(buildOutboxEnvelope(fulfillment).payload).toEqual(fulfillment.payload);
    expect(() =>
      buildOutboxEnvelope({ ...fulfillment, payload: { orderId: event.payload.orderId } }),
    ).toThrow(/orderItemId/);
  });

  it('builds a versioned envelope with a stable message id', () => {
    const envelope = buildOutboxEnvelope(event);
    expect(envelope).toEqual({
      messageId: event.id,
      eventType: 'PAYMENT_REQUESTED',
      version: 1,
      correlationId: event.payload.orderId,
      occurredAt: '2026-12-31T12:00:00.000Z',
      payload: event.payload,
    });
    expect(buildOutboxEnvelope(event).messageId).toBe(event.id);
  });

  it('requires orderId and paymentId on payment-requested payloads', () => {
    expect(() => validatePaymentRequestedPayload({ orderId: event.payload.orderId })).toThrow(/paymentId/);
    expect(() => validatePaymentRequestedPayload({ paymentId: event.payload.paymentId })).toThrow(/orderId/);
  });

  it('strips durable trace context before building the published envelope', () => {
    const envelope = buildOutboxEnvelope({
      ...event,
      payload: {
        ...event.payload,
        traceContext: {
          traceparent: '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01',
        },
      },
    });
    expect(envelope.payload).toEqual(event.payload);
    expect(envelope.payload).not.toHaveProperty('traceContext');
  });

  it('serializes bigint values as strings', () => {
    const envelope = buildOutboxEnvelope(event);
    const serialized = serializeOutboxMessage({
      ...envelope,
      payload: { ...envelope.payload, amount: 100000n },
    });
    expect(JSON.parse(serialized.toString()).payload.amount).toBe('100000');
  });
});
