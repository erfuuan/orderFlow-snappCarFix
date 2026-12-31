import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
} from 'prom-client';
import {
  HTTP_DURATION_BUCKETS,
  ORDER_DURATION_BUCKETS,
  REDIS_DURATION_BUCKETS,
  TERMINAL_ORDER_STATUSES,
  WORK_DURATION_BUCKETS,
  type FulfillmentReason,
} from './metrics.constants.js';

export const CUSTOM_METRIC_NAMES = [
  'orderflow_http_requests_total',
  'orderflow_http_request_duration_seconds',
  'orderflow_http_requests_in_flight',
  'orderflow_orders_created_total',
  'orderflow_order_status_transitions_total',
  'orderflow_order_end_to_end_duration_seconds',
  'orderflow_order_idempotency_requests_total',
  'orderflow_payment_attempts_total',
  'orderflow_payment_outcomes_total',
  'orderflow_payment_duration_seconds',
  'orderflow_payment_reconciliation_total',
  'orderflow_payment_reconciliation_duration_seconds',
  'orderflow_payment_active_jobs',
  'orderflow_fulfillment_attempts_total',
  'orderflow_fulfillment_outcomes_total',
  'orderflow_fulfillment_duration_seconds',
  'orderflow_fulfillment_active_jobs',
  'orderflow_rabbitmq_messages_received_total',
  'orderflow_rabbitmq_message_dispositions_total',
  'orderflow_rabbitmq_message_processing_duration_seconds',
  'orderflow_rabbitmq_duplicate_messages_total',
  'orderflow_rabbitmq_publish_total',
  'orderflow_rabbitmq_publish_duration_seconds',
  'orderflow_rabbitmq_connection_up',
  'orderflow_outbox_claimed_total',
  'orderflow_outbox_publish_total',
  'orderflow_outbox_publish_duration_seconds',
  'orderflow_outbox_publication_lag_seconds',
  'orderflow_outbox_events',
  'orderflow_outbox_oldest_pending_age_seconds',
  'orderflow_outbox_active_jobs',
  'orderflow_metrics_snapshot_success',
  'orderflow_metrics_snapshot_timestamp_seconds',
  'orderflow_recovery_runs_total',
  'orderflow_recovery_duration_seconds',
  'orderflow_recovery_items_total',
  'orderflow_expired_leases_total',
  'orderflow_retry_scheduled_total',
  'orderflow_retry_exhausted_total',
  'orderflow_redis_connection_up',
  'orderflow_redis_operations_total',
  'orderflow_redis_operation_duration_seconds',
  'orderflow_cache_requests_total',
  'orderflow_distributed_lock_attempts_total',
  'orderflow_distributed_lock_acquisition_duration_seconds',
  'orderflow_postgres_pool_connections',
  'orderflow_postgres_pool_idle_connections',
  'orderflow_postgres_pool_waiting_requests',
  'orderflow_postgres_pool_max_connections',
  'orderflow_postgres_pool_active_connections',
] as const;

@Injectable()
export class MetricsService {
  private readonly logger = new Logger(MetricsService.name);
  readonly registry = new Registry();
  readonly enabled: boolean;

  readonly httpRequests: Counter<'method' | 'route' | 'status_code'>;
  readonly httpDuration: Histogram<'method' | 'route' | 'status_code'>;
  readonly httpInFlight: Gauge<'method' | 'route'>;
  readonly ordersCreated: Counter;
  readonly orderTransitions: Counter<'from_status' | 'to_status'>;
  readonly orderDuration: Histogram<'outcome'>;
  readonly orderIdempotency: Counter<'outcome'>;
  readonly paymentAttempts: Counter;
  readonly paymentOutcomes: Counter<'outcome'>;
  readonly paymentDuration: Histogram<'outcome'>;
  readonly paymentReconciliation: Counter<'outcome'>;
  readonly paymentReconciliationDuration: Histogram<'outcome'>;
  readonly paymentActiveJobs: Gauge;
  readonly fulfillmentAttempts: Counter<'product_type'>;
  readonly fulfillmentOutcomes: Counter<'product_type' | 'outcome' | 'reason'>;
  readonly fulfillmentDuration: Histogram<'product_type' | 'outcome'>;
  readonly fulfillmentActiveJobs: Gauge<'product_type'>;
  readonly rabbitReceived: Counter<'worker'>;
  readonly rabbitDispositions: Counter<'worker' | 'disposition'>;
  readonly rabbitProcessingDuration: Histogram<'worker'>;
  readonly rabbitDuplicates: Counter<'worker'>;
  readonly rabbitPublish: Counter<'outcome'>;
  readonly rabbitPublishDuration: Histogram<'outcome'>;
  readonly rabbitConnectionUp: Gauge;
  readonly outboxClaimed: Counter;
  readonly outboxPublish: Counter<'outcome'>;
  readonly outboxPublishDuration: Histogram<'outcome'>;
  readonly outboxPublicationLag: Histogram;
  readonly outboxEvents: Gauge<'status'>;
  readonly outboxOldestPendingAge: Gauge;
  readonly outboxActiveJobs: Gauge;
  readonly snapshotSuccess: Gauge;
  readonly snapshotTimestamp: Gauge;
  readonly recoveryRuns: Counter<'recovery_type' | 'outcome'>;
  readonly recoveryDuration: Histogram<'recovery_type'>;
  readonly recoveryItems: Counter<'recovery_type' | 'outcome'>;
  readonly expiredLeases: Counter<'recovery_type'>;
  readonly retryScheduled: Counter<'trigger' | 'product_type'>;
  readonly retryExhausted: Counter<'trigger' | 'product_type'>;
  readonly redisConnectionUp: Gauge;
  readonly redisOperations: Counter<'operation' | 'outcome'>;
  readonly redisDuration: Histogram<'operation'>;
  readonly cacheRequests: Counter<'result'>;
  readonly lockAttempts: Counter<'outcome'>;
  readonly lockDuration: Histogram<'outcome'>;
  readonly postgresConnections: Gauge;
  readonly postgresIdle: Gauge;
  readonly postgresWaiting: Gauge;
  readonly postgresMax: Gauge;
  readonly postgresActive: Gauge;

  constructor(config: ConfigService) {
    this.enabled = config.get<boolean>('metrics.enabled') !== false;
    this.registry.setDefaultLabels({});

    this.httpRequests = this.counter('orderflow_http_requests_total', 'Completed HTTP requests', [
      'method',
      'route',
      'status_code',
    ]);
    this.httpDuration = this.histogram(
      'orderflow_http_request_duration_seconds',
      'HTTP request duration in seconds',
      ['method', 'route', 'status_code'],
      HTTP_DURATION_BUCKETS,
    );
    this.httpInFlight = this.gauge('orderflow_http_requests_in_flight', 'In-flight HTTP requests', ['method', 'route']);
    this.ordersCreated = this.counter('orderflow_orders_created_total', 'Orders created after a successful commit');
    this.orderTransitions = this.counter('orderflow_order_status_transitions_total', 'Committed order status transitions', [
      'from_status',
      'to_status',
    ]);
    this.orderDuration = this.histogram(
      'orderflow_order_end_to_end_duration_seconds',
      'Order duration from creation to a terminal status',
      ['outcome'],
      ORDER_DURATION_BUCKETS,
    );
    this.orderIdempotency = this.counter('orderflow_order_idempotency_requests_total', 'Order create idempotency outcomes', [
      'outcome',
    ]);
    this.paymentAttempts = this.counter('orderflow_payment_attempts_total', 'Payment provider charge attempts');
    this.paymentOutcomes = this.counter('orderflow_payment_outcomes_total', 'Committed payment outcomes', ['outcome']);
    this.paymentDuration = this.histogram(
      'orderflow_payment_duration_seconds',
      'Payment provider execution duration',
      ['outcome'],
      WORK_DURATION_BUCKETS,
    );
    this.paymentReconciliation = this.counter('orderflow_payment_reconciliation_total', 'Payment reconciliation outcomes', [
      'outcome',
    ]);
    this.paymentReconciliationDuration = this.histogram(
      'orderflow_payment_reconciliation_duration_seconds',
      'Payment reconciliation duration',
      ['outcome'],
      WORK_DURATION_BUCKETS,
    );
    this.paymentActiveJobs = this.gauge('orderflow_payment_active_jobs', 'Payment jobs currently being processed');
    this.fulfillmentAttempts = this.counter('orderflow_fulfillment_attempts_total', 'Fulfillment processing attempts', [
      'product_type',
    ]);
    this.fulfillmentOutcomes = this.counter('orderflow_fulfillment_outcomes_total', 'Committed fulfillment outcomes', [
      'product_type',
      'outcome',
      'reason',
    ]);
    this.fulfillmentDuration = this.histogram(
      'orderflow_fulfillment_duration_seconds',
      'Fulfillment processing duration',
      ['product_type', 'outcome'],
      WORK_DURATION_BUCKETS,
    );
    this.fulfillmentActiveJobs = this.gauge('orderflow_fulfillment_active_jobs', 'Fulfillment jobs currently being processed', [
      'product_type',
    ]);
    this.rabbitReceived = this.counter('orderflow_rabbitmq_messages_received_total', 'RabbitMQ deliveries received', [
      'worker',
    ]);
    this.rabbitDispositions = this.counter(
      'orderflow_rabbitmq_message_dispositions_total',
      'Successful RabbitMQ disposition operations',
      ['worker', 'disposition'],
    );
    this.rabbitProcessingDuration = this.histogram(
      'orderflow_rabbitmq_message_processing_duration_seconds',
      'RabbitMQ message processing duration',
      ['worker'],
      WORK_DURATION_BUCKETS,
    );
    this.rabbitDuplicates = this.counter('orderflow_rabbitmq_duplicate_messages_total', 'Duplicate RabbitMQ deliveries', [
      'worker',
    ]);
    this.rabbitPublish = this.counter('orderflow_rabbitmq_publish_total', 'RabbitMQ publication outcomes', ['outcome']);
    this.rabbitPublishDuration = this.histogram(
      'orderflow_rabbitmq_publish_duration_seconds',
      'RabbitMQ publication duration',
      ['outcome'],
      WORK_DURATION_BUCKETS,
    );
    this.rabbitConnectionUp = this.gauge('orderflow_rabbitmq_connection_up', 'RabbitMQ connection availability');
    this.outboxClaimed = this.counter('orderflow_outbox_claimed_total', 'Outbox events claimed for publication');
    this.outboxPublish = this.counter('orderflow_outbox_publish_total', 'Outbox publication outcomes', ['outcome']);
    this.outboxPublishDuration = this.histogram(
      'orderflow_outbox_publish_duration_seconds',
      'Outbox publication duration',
      ['outcome'],
      WORK_DURATION_BUCKETS,
    );
    this.outboxPublicationLag = this.histogram(
      'orderflow_outbox_publication_lag_seconds',
      'Lag from outbox event creation to successful publication',
      [],
      ORDER_DURATION_BUCKETS,
    );
    this.outboxEvents = this.gauge('orderflow_outbox_events', 'Outbox events by status', ['status']);
    this.outboxOldestPendingAge = this.gauge(
      'orderflow_outbox_oldest_pending_age_seconds',
      'Age of the oldest pending outbox event',
    );
    this.outboxActiveJobs = this.gauge('orderflow_outbox_active_jobs', 'Outbox publication jobs currently in flight');
    this.snapshotSuccess = this.gauge('orderflow_metrics_snapshot_success', 'Whether the last metrics snapshot refresh succeeded');
    this.snapshotTimestamp = this.gauge(
      'orderflow_metrics_snapshot_timestamp_seconds',
      'Unix timestamp of the last successful metrics snapshot',
    );
    this.recoveryRuns = this.counter('orderflow_recovery_runs_total', 'Recovery cron executions', ['recovery_type', 'outcome']);
    this.recoveryDuration = this.histogram(
      'orderflow_recovery_duration_seconds',
      'Recovery execution duration',
      ['recovery_type'],
      WORK_DURATION_BUCKETS,
    );
    this.recoveryItems = this.counter('orderflow_recovery_items_total', 'Items handled by recovery', [
      'recovery_type',
      'outcome',
    ]);
    this.expiredLeases = this.counter('orderflow_expired_leases_total', 'Expired processing leases recovered', [
      'recovery_type',
    ]);
    this.retryScheduled = this.counter('orderflow_retry_scheduled_total', 'Retries scheduled', ['trigger', 'product_type']);
    this.retryExhausted = this.counter('orderflow_retry_exhausted_total', 'Retry budgets exhausted', ['trigger', 'product_type']);
    this.redisConnectionUp = this.gauge('orderflow_redis_connection_up', 'Redis connection availability');
    this.redisOperations = this.counter('orderflow_redis_operations_total', 'Redis operation outcomes', [
      'operation',
      'outcome',
    ]);
    this.redisDuration = this.histogram(
      'orderflow_redis_operation_duration_seconds',
      'Redis operation duration',
      ['operation'],
      REDIS_DURATION_BUCKETS,
    );
    this.cacheRequests = this.counter('orderflow_cache_requests_total', 'Dashboard cache lookups', ['result']);
    this.lockAttempts = this.counter('orderflow_distributed_lock_attempts_total', 'Distributed lock acquisition attempts', [
      'outcome',
    ]);
    this.lockDuration = this.histogram(
      'orderflow_distributed_lock_acquisition_duration_seconds',
      'Distributed lock acquisition duration',
      ['outcome'],
      REDIS_DURATION_BUCKETS,
    );
    this.postgresConnections = this.gauge('orderflow_postgres_pool_connections', 'PostgreSQL pool connections');
    this.postgresIdle = this.gauge('orderflow_postgres_pool_idle_connections', 'Idle PostgreSQL pool connections');
    this.postgresWaiting = this.gauge('orderflow_postgres_pool_waiting_requests', 'PostgreSQL pool waiting requests');
    this.postgresMax = this.gauge('orderflow_postgres_pool_max_connections', 'Configured PostgreSQL pool maximum');
    this.postgresActive = this.gauge('orderflow_postgres_pool_active_connections', 'Active PostgreSQL pool connections');

    if (this.enabled && !this.registry.getSingleMetric('process_cpu_user_seconds_total')) {
      collectDefaultMetrics({ register: this.registry });
    }
  }

  async metrics(): Promise<string> {
    return this.registry.metrics();
  }

  contentType(): string {
    return this.registry.contentType;
  }

  recordHttp(method: string, route: string, statusCode: string, durationSeconds: number): void {
    this.safe(() => {
      const labels = { method, route, status_code: statusCode };
      this.httpRequests.inc(labels);
      this.httpDuration.observe(labels, durationSeconds);
    });
  }

  incHttpInFlight(method: string, route: string): void {
    this.safe(() => this.httpInFlight.inc({ method, route }));
  }

  decHttpInFlight(method: string, route: string): void {
    this.safe(() => this.httpInFlight.dec({ method, route }));
  }

  recordOrderCreated(): void {
    this.safe(() => {
      this.ordersCreated.inc();
      this.orderIdempotency.inc({ outcome: 'created' });
    });
  }

  recordIdempotency(outcome: 'replay' | 'conflict'): void {
    this.safe(() => this.orderIdempotency.inc({ outcome }));
  }

  recordOrderTransition(fromStatus: string, toStatus: string, createdAt?: Date): void {
    if (fromStatus === toStatus) return;
    this.safe(() => {
      this.orderTransitions.inc({ from_status: fromStatus, to_status: toStatus });
      if (createdAt && TERMINAL_ORDER_STATUSES.has(toStatus)) {
        this.orderDuration.observe({ outcome: toStatus.toLowerCase() }, Math.max(0, (Date.now() - createdAt.getTime()) / 1000));
      }
    });
  }

  recordPaymentAttempt(): void {
    this.safe(() => this.paymentAttempts.inc());
  }

  recordPaymentCommit(outcome: string, reconciliation: boolean): void {
    this.safe(() => {
      if (reconciliation) this.paymentReconciliation.inc({ outcome });
      else this.paymentOutcomes.inc({ outcome });
    });
  }

  recordPaymentDuration(outcome: string, durationSeconds: number, reconciliation: boolean): void {
    this.safe(() => {
      if (reconciliation) this.paymentReconciliationDuration.observe({ outcome }, durationSeconds);
      else this.paymentDuration.observe({ outcome }, durationSeconds);
    });
  }

  incPaymentActive(): void {
    this.safe(() => this.paymentActiveJobs.inc());
  }

  decPaymentActive(): void {
    this.safe(() => this.paymentActiveJobs.dec());
  }

  recordFulfillmentAttempt(productType: string): void {
    this.safe(() => this.fulfillmentAttempts.inc({ product_type: productType }));
  }

  recordFulfillmentOutcome(
    productType: string,
    outcome: string,
    reason: FulfillmentReason,
    durationSeconds: number,
  ): void {
    this.safe(() => {
      this.fulfillmentOutcomes.inc({ product_type: productType, outcome, reason });
      this.fulfillmentDuration.observe({ product_type: productType, outcome }, durationSeconds);
    });
  }

  incFulfillmentActive(productType: string): void {
    this.safe(() => this.fulfillmentActiveJobs.inc({ product_type: productType }));
  }

  decFulfillmentActive(productType: string): void {
    this.safe(() => this.fulfillmentActiveJobs.dec({ product_type: productType }));
  }

  recordRabbitReceived(worker: string): void {
    this.safe(() => this.rabbitReceived.inc({ worker }));
  }

  recordRabbitDisposition(worker: string, disposition: string): void {
    this.safe(() => this.rabbitDispositions.inc({ worker, disposition }));
  }

  recordRabbitDuration(worker: string, durationSeconds: number): void {
    this.safe(() => this.rabbitProcessingDuration.observe({ worker }, durationSeconds));
  }

  recordRabbitDuplicate(worker: string): void {
    this.safe(() => this.rabbitDuplicates.inc({ worker }));
  }

  recordRabbitPublish(outcome: 'confirmed' | 'failure', durationSeconds: number): void {
    this.safe(() => {
      this.rabbitPublish.inc({ outcome });
      this.rabbitPublishDuration.observe({ outcome }, durationSeconds);
    });
  }

  setRabbitConnection(up: boolean): void {
    this.safe(() => this.rabbitConnectionUp.set(up ? 1 : 0));
  }

  recordOutboxClaimed(count: number): void {
    this.safe(() => this.outboxClaimed.inc(count));
  }

  recordOutboxPublish(outcome: 'confirmed' | 'failure' | 'retry', durationSeconds: number, lagSeconds?: number): void {
    this.safe(() => {
      this.outboxPublish.inc({ outcome });
      this.outboxPublishDuration.observe({ outcome }, durationSeconds);
      if (outcome === 'confirmed' && lagSeconds !== undefined) {
        this.outboxPublicationLag.observe(lagSeconds);
      }
    });
  }

  setOutboxSnapshot(stats: {
    pending: number;
    processing: number;
    failed: number;
    published: number;
    oldestPendingAgeSeconds: number;
  }): void {
    this.safe(() => {
      this.outboxEvents.set({ status: 'PENDING' }, stats.pending);
      this.outboxEvents.set({ status: 'PROCESSING' }, stats.processing);
      this.outboxEvents.set({ status: 'FAILED' }, stats.failed);
      this.outboxEvents.set({ status: 'PUBLISHED' }, stats.published);
      this.outboxOldestPendingAge.set(stats.oldestPendingAgeSeconds);
      this.snapshotSuccess.set(1);
      this.snapshotTimestamp.set(Date.now() / 1000);
    });
  }

  markSnapshotFailure(): void {
    this.safe(() => this.snapshotSuccess.set(0));
  }

  markSnapshotSuccess(): void {
    this.safe(() => {
      this.snapshotSuccess.set(1);
      this.snapshotTimestamp.set(Date.now() / 1000);
    });
  }

  setOutboxActiveJobs(count: number): void {
    this.safe(() => this.outboxActiveJobs.set(count));
  }

  recordRecoveryRun(recoveryType: string, outcome: string, durationSeconds: number): void {
    this.safe(() => {
      this.recoveryRuns.inc({ recovery_type: recoveryType, outcome });
      this.recoveryDuration.observe({ recovery_type: recoveryType }, durationSeconds);
    });
  }

  recordRecoveryItem(recoveryType: string, outcome: string, count = 1): void {
    this.safe(() => this.recoveryItems.inc({ recovery_type: recoveryType, outcome }, count));
  }

  recordExpiredLease(recoveryType: string): void {
    this.safe(() => this.expiredLeases.inc({ recovery_type: recoveryType }));
  }

  recordRetryScheduled(trigger: string, productType: string): void {
    this.safe(() => this.retryScheduled.inc({ trigger, product_type: productType }));
  }

  recordRetryExhausted(trigger: string, productType: string): void {
    this.safe(() => this.retryExhausted.inc({ trigger, product_type: productType }));
  }

  setRedisConnection(up: boolean): void {
    this.safe(() => this.redisConnectionUp.set(up ? 1 : 0));
  }

  recordRedisOperation(operation: string, outcome: 'success' | 'failure', durationSeconds: number): void {
    this.safe(() => {
      this.redisOperations.inc({ operation, outcome });
      this.redisDuration.observe({ operation }, durationSeconds);
    });
  }

  recordCache(result: 'hit' | 'miss' | 'fallback'): void {
    this.safe(() => this.cacheRequests.inc({ result }));
  }

  recordLock(outcome: 'acquired' | 'contention' | 'failure', durationSeconds: number): void {
    this.safe(() => {
      this.lockAttempts.inc({ outcome });
      this.lockDuration.observe({ outcome }, durationSeconds);
    });
  }

  setPostgresPool(stats: { connections: number; idle: number; waiting: number; max: number; active: number }): void {
    this.safe(() => {
      this.postgresConnections.set(stats.connections);
      this.postgresIdle.set(stats.idle);
      this.postgresWaiting.set(stats.waiting);
      this.postgresMax.set(stats.max);
      this.postgresActive.set(stats.active);
    });
  }

  private counter<T extends string>(name: string, help: string, labelNames: T[] = []): Counter<T> {
    return new Counter({ name, help, labelNames, registers: [this.registry] });
  }

  private gauge<T extends string>(name: string, help: string, labelNames: T[] = []): Gauge<T> {
    return new Gauge({ name, help, labelNames, registers: [this.registry] });
  }

  private histogram<T extends string>(
    name: string,
    help: string,
    labelNames: T[],
    buckets: number[],
  ): Histogram<T> {
    return new Histogram({ name, help, labelNames, buckets, registers: [this.registry] });
  }

  private safe(record: () => void): void {
    if (!this.enabled) return;
    try {
      record();
    } catch (error) {
      this.logger.warn(`Metrics recording failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
