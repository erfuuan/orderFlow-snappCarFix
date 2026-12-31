import type { Channel } from 'amqplib';
import {
  ORDERFLOW_EVENTS_EXCHANGE,
  ORDERFLOW_PAYMENT_QUEUE,
  PAYMENT_REQUESTED_ROUTING_KEY,
} from '../outbox/outbox.constants.js';
import {
  FULFILLMENT_DIGITAL_ROUTING_KEY,
  FULFILLMENT_PHYSICAL_ROUTING_KEY,
  FULFILLMENT_SUBSCRIPTION_ROUTING_KEY,
  ORDERFLOW_DLX_EXCHANGE,
  ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE,
  ORDERFLOW_FULFILLMENT_PHYSICAL_QUEUE,
  ORDERFLOW_FULFILLMENT_SUBSCRIPTION_QUEUE,
  ORDERFLOW_PAYMENT_DLQ,
  ORDERFLOW_PAYMENT_RETRY_QUEUE,
  ORDERFLOW_RETRY_EXCHANGE,
  PAYMENT_DEAD_ROUTING_KEY,
  PAYMENT_RETRY_ROUTING_KEY,
} from '../../modules/payments/payment.constants.js';
import {
  FULFILLMENT_DIGITAL_DEAD_ROUTING_KEY,
  FULFILLMENT_DIGITAL_RETRY_ROUTING_KEY,
  FULFILLMENT_PHYSICAL_DEAD_ROUTING_KEY,
  FULFILLMENT_PHYSICAL_RETRY_ROUTING_KEY,
  FULFILLMENT_SUBSCRIPTION_DEAD_ROUTING_KEY,
  FULFILLMENT_SUBSCRIPTION_RETRY_ROUTING_KEY,
  ORDERFLOW_FULFILLMENT_DIGITAL_DLQ,
  ORDERFLOW_FULFILLMENT_DIGITAL_RETRY_QUEUE,
  ORDERFLOW_FULFILLMENT_PHYSICAL_DLQ,
  ORDERFLOW_FULFILLMENT_PHYSICAL_RETRY_QUEUE,
  ORDERFLOW_FULFILLMENT_SUBSCRIPTION_DLQ,
  ORDERFLOW_FULFILLMENT_SUBSCRIPTION_RETRY_QUEUE,
} from '../../modules/fulfillment/fulfillment.constants.js';

const QUORUM_QUEUE = { durable: true, arguments: { 'x-queue-type': 'quorum' } } as const;

/**
 * Declares OrderFlow exchanges, queues and bindings idempotently.
 * The existing payment queue keeps its original quorum arguments so reconnects do not raise PRECONDITION_FAILED.
 */
export async function declareOrderflowTopology(
  channel: Channel,
  retryDelayMs: number,
  fulfillmentRetryDelayMs = retryDelayMs,
): Promise<void> {
  await channel.assertExchange(ORDERFLOW_EVENTS_EXCHANGE, 'topic', { durable: true });
  await channel.assertExchange(ORDERFLOW_RETRY_EXCHANGE, 'direct', { durable: true });
  await channel.assertExchange(ORDERFLOW_DLX_EXCHANGE, 'direct', { durable: true });

  await channel.assertQueue(ORDERFLOW_PAYMENT_QUEUE, QUORUM_QUEUE);
  await channel.bindQueue(ORDERFLOW_PAYMENT_QUEUE, ORDERFLOW_EVENTS_EXCHANGE, PAYMENT_REQUESTED_ROUTING_KEY);

  await channel.assertQueue(ORDERFLOW_PAYMENT_RETRY_QUEUE, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-message-ttl': retryDelayMs,
      'x-dead-letter-exchange': ORDERFLOW_EVENTS_EXCHANGE,
      'x-dead-letter-routing-key': PAYMENT_REQUESTED_ROUTING_KEY,
      'x-dead-letter-strategy': 'at-least-once',
      'x-overflow': 'reject-publish',
    },
  });
  await channel.bindQueue(ORDERFLOW_PAYMENT_RETRY_QUEUE, ORDERFLOW_RETRY_EXCHANGE, PAYMENT_RETRY_ROUTING_KEY);

  await channel.assertQueue(ORDERFLOW_PAYMENT_DLQ, QUORUM_QUEUE);
  await channel.bindQueue(ORDERFLOW_PAYMENT_DLQ, ORDERFLOW_DLX_EXCHANGE, PAYMENT_DEAD_ROUTING_KEY);

  await channel.assertQueue(ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE, QUORUM_QUEUE);
  await channel.bindQueue(
    ORDERFLOW_FULFILLMENT_DIGITAL_QUEUE,
    ORDERFLOW_EVENTS_EXCHANGE,
    FULFILLMENT_DIGITAL_ROUTING_KEY,
  );

  await channel.assertQueue(ORDERFLOW_FULFILLMENT_DIGITAL_RETRY_QUEUE, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-message-ttl': fulfillmentRetryDelayMs,
      'x-dead-letter-exchange': ORDERFLOW_EVENTS_EXCHANGE,
      'x-dead-letter-routing-key': FULFILLMENT_DIGITAL_ROUTING_KEY,
      'x-dead-letter-strategy': 'at-least-once',
      'x-overflow': 'reject-publish',
    },
  });
  await channel.bindQueue(
    ORDERFLOW_FULFILLMENT_DIGITAL_RETRY_QUEUE,
    ORDERFLOW_RETRY_EXCHANGE,
    FULFILLMENT_DIGITAL_RETRY_ROUTING_KEY,
  );

  await channel.assertQueue(ORDERFLOW_FULFILLMENT_DIGITAL_DLQ, QUORUM_QUEUE);
  await channel.bindQueue(
    ORDERFLOW_FULFILLMENT_DIGITAL_DLQ,
    ORDERFLOW_DLX_EXCHANGE,
    FULFILLMENT_DIGITAL_DEAD_ROUTING_KEY,
  );

  await channel.assertQueue(ORDERFLOW_FULFILLMENT_SUBSCRIPTION_QUEUE, QUORUM_QUEUE);
  await channel.bindQueue(
    ORDERFLOW_FULFILLMENT_SUBSCRIPTION_QUEUE,
    ORDERFLOW_EVENTS_EXCHANGE,
    FULFILLMENT_SUBSCRIPTION_ROUTING_KEY,
  );

  await channel.assertQueue(ORDERFLOW_FULFILLMENT_SUBSCRIPTION_RETRY_QUEUE, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-message-ttl': fulfillmentRetryDelayMs,
      'x-dead-letter-exchange': ORDERFLOW_EVENTS_EXCHANGE,
      'x-dead-letter-routing-key': FULFILLMENT_SUBSCRIPTION_ROUTING_KEY,
      'x-dead-letter-strategy': 'at-least-once',
      'x-overflow': 'reject-publish',
    },
  });
  await channel.bindQueue(
    ORDERFLOW_FULFILLMENT_SUBSCRIPTION_RETRY_QUEUE,
    ORDERFLOW_RETRY_EXCHANGE,
    FULFILLMENT_SUBSCRIPTION_RETRY_ROUTING_KEY,
  );

  await channel.assertQueue(ORDERFLOW_FULFILLMENT_SUBSCRIPTION_DLQ, QUORUM_QUEUE);
  await channel.bindQueue(
    ORDERFLOW_FULFILLMENT_SUBSCRIPTION_DLQ,
    ORDERFLOW_DLX_EXCHANGE,
    FULFILLMENT_SUBSCRIPTION_DEAD_ROUTING_KEY,
  );

  await channel.assertQueue(ORDERFLOW_FULFILLMENT_PHYSICAL_QUEUE, QUORUM_QUEUE);
  await channel.bindQueue(
    ORDERFLOW_FULFILLMENT_PHYSICAL_QUEUE,
    ORDERFLOW_EVENTS_EXCHANGE,
    FULFILLMENT_PHYSICAL_ROUTING_KEY,
  );

  await channel.assertQueue(ORDERFLOW_FULFILLMENT_PHYSICAL_RETRY_QUEUE, {
    durable: true,
    arguments: {
      'x-queue-type': 'quorum',
      'x-message-ttl': fulfillmentRetryDelayMs,
      'x-dead-letter-exchange': ORDERFLOW_EVENTS_EXCHANGE,
      'x-dead-letter-routing-key': FULFILLMENT_PHYSICAL_ROUTING_KEY,
      'x-dead-letter-strategy': 'at-least-once',
      'x-overflow': 'reject-publish',
    },
  });
  await channel.bindQueue(
    ORDERFLOW_FULFILLMENT_PHYSICAL_RETRY_QUEUE,
    ORDERFLOW_RETRY_EXCHANGE,
    FULFILLMENT_PHYSICAL_RETRY_ROUTING_KEY,
  );

  await channel.assertQueue(ORDERFLOW_FULFILLMENT_PHYSICAL_DLQ, QUORUM_QUEUE);
  await channel.bindQueue(
    ORDERFLOW_FULFILLMENT_PHYSICAL_DLQ,
    ORDERFLOW_DLX_EXCHANGE,
    FULFILLMENT_PHYSICAL_DEAD_ROUTING_KEY,
  );
}
