import { validateEnv } from './env.validation.js';

export default () => {
  const env = validateEnv(process.env);

  return {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    corsOrigins: env.CORS_ORIGINS,
    postgres: {
      host: env.POSTGRES_HOST,
      port: env.POSTGRES_PORT,
      user: env.POSTGRES_USER,
      password: env.POSTGRES_PASSWORD,
      database: env.POSTGRES_DB,
      poolMax: env.POSTGRES_POOL_MAX,
      poolIdleTimeoutMs: env.POSTGRES_POOL_IDLE_TIMEOUT_MS,
      poolConnectionTimeoutMs: env.POSTGRES_POOL_CONNECTION_TIMEOUT_MS,
    },
    redis: {
      host: env.REDIS_HOST,
      port: env.REDIS_PORT,
      password: env.REDIS_PASSWORD,
      db: env.REDIS_DB,
    },
    rabbitmq: {
      host: env.RABBITMQ_HOST,
      port: env.RABBITMQ_PORT,
      user: env.RABBITMQ_USER,
      password: env.RABBITMQ_PASSWORD,
      vhost: env.RABBITMQ_VHOST,
      prefetch: env.RABBITMQ_PREFETCH,
    },
    payment: {
      consumerPrefetch: env.PAYMENT_CONSUMER_PREFETCH,
      providerTimeoutMs: env.PAYMENT_PROVIDER_TIMEOUT_MS,
      processingLeaseMs: env.PAYMENT_PROCESSING_LEASE_MS,
      maxAttempts: env.PAYMENT_MAX_ATTEMPTS,
      retryDelayMs: env.PAYMENT_RETRY_DELAY_MS,
      retryMaxAttempts: env.PAYMENT_RETRY_MAX_ATTEMPTS,
      recoveryCronExpression: env.PAYMENT_RECOVERY_CRON_EXPRESSION,
      recoveryBatchSize: env.PAYMENT_RECOVERY_BATCH_SIZE,
      recoveryConcurrency: env.PAYMENT_RECOVERY_CONCURRENCY,
      reconciliationMaxAttempts: env.PAYMENT_RECONCILIATION_MAX_ATTEMPTS,
      reconciliationBaseDelayMs: env.PAYMENT_RECONCILIATION_BASE_DELAY_MS,
      reconciliationMaxDelayMs: env.PAYMENT_RECONCILIATION_MAX_DELAY_MS,
      lockTtlMs: env.PAYMENT_LOCK_TTL_MS,
      shutdownTimeoutMs: env.PAYMENT_SHUTDOWN_TIMEOUT_MS,
      simulationSuccessRate: env.PAYMENT_SIMULATION_SUCCESS_RATE,
      simulationFailureRate: env.PAYMENT_SIMULATION_FAILURE_RATE,
      simulationTimeoutRate: env.PAYMENT_SIMULATION_TIMEOUT_RATE,
    },
    fulfillment: {
      consumerPrefetch: env.FULFILLMENT_CONSUMER_PREFETCH,
      processingLeaseMs: env.FULFILLMENT_PROCESSING_LEASE_MS,
      maxAttempts: env.FULFILLMENT_MAX_ATTEMPTS,
      retryBaseDelayMs: env.FULFILLMENT_RETRY_BASE_DELAY_MS,
      retryMaxDelayMs: env.FULFILLMENT_RETRY_MAX_DELAY_MS,
      transportRetryDelayMs: env.FULFILLMENT_TRANSPORT_RETRY_DELAY_MS,
      transportMaxRetries: env.FULFILLMENT_TRANSPORT_MAX_RETRIES,
      recoveryCronExpression: env.FULFILLMENT_RECOVERY_CRON_EXPRESSION,
      recoveryBatchSize: env.FULFILLMENT_RECOVERY_BATCH_SIZE,
      recoveryConcurrency: env.FULFILLMENT_RECOVERY_CONCURRENCY,
      lockTtlMs: env.FULFILLMENT_LOCK_TTL_MS,
      shutdownTimeoutMs: env.FULFILLMENT_SHUTDOWN_TIMEOUT_MS,
      physicalRecoveryEnabled: env.PHYSICAL_RECOVERY_ENABLED,
      pendingRecoveryGraceMs: env.FULFILLMENT_PENDING_RECOVERY_GRACE_MS,
      pendingRecoveryMaxOutboxEvents: env.FULFILLMENT_PENDING_RECOVERY_MAX_OUTBOX_EVENTS,
    },
    manualRetry: {
      additionalAttempts: env.MANUAL_RETRY_ADDITIONAL_ATTEMPTS,
      maxTotalAttempts: env.MANUAL_RETRY_MAX_TOTAL_ATTEMPTS,
    },
    outbox: {
      cronExpression: env.OUTBOX_CRON_EXPRESSION,
      batchSize: env.OUTBOX_BATCH_SIZE,
      publishConcurrency: env.OUTBOX_PUBLISH_CONCURRENCY,
      leaseDurationMs: env.OUTBOX_LEASE_DURATION_MS,
      maxAttempts: env.OUTBOX_MAX_ATTEMPTS,
      retryBaseDelayMs: env.OUTBOX_RETRY_BASE_DELAY_MS,
      retryMaxDelayMs: env.OUTBOX_RETRY_MAX_DELAY_MS,
      publishConfirmTimeoutMs: env.OUTBOX_PUBLISH_CONFIRM_TIMEOUT_MS,
      shutdownTimeoutMs: env.OUTBOX_SHUTDOWN_TIMEOUT_MS,
    },
    orderCreateRateLimit: {
      limit: env.ORDER_CREATE_RATE_LIMIT,
      windowMs: env.ORDER_CREATE_RATE_LIMIT_WINDOW_MS,
    },
    jwt: {
      secret: env.JWT_SECRET,
      expiresIn: env.JWT_EXPIRES_IN,
    },
    authLoginRateLimit: {
      limit: env.AUTH_LOGIN_RATE_LIMIT,
    },
    authSignupRateLimit: {
      limit: env.AUTH_SIGNUP_RATE_LIMIT,
    },
    authRateLimit: {
      windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
    },
    observe: {
      appKey: env.OBSERVE_APP_KEY,
      appSecret: env.OBSERVE_APP_SECRET,
      serviceId: env.OBSERVE_SERVICE_ID,
    },
    metrics: {
      enabled: env.METRICS_ENABLED,
      host: env.METRICS_HOST,
      port: env.METRICS_PORT ?? 0,
      snapshotIntervalMs: env.METRICS_SNAPSHOT_INTERVAL_MS,
    },
    tracing: {
      enabled: env.TRACING_ENABLED,
      tracesEndpoint: env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT,
      sampler: env.OTEL_TRACES_SAMPLER,
      samplerArg: env.OTEL_TRACES_SAMPLER_ARG,
      exporterTimeoutMs: env.OTEL_EXPORTER_OTLP_TIMEOUT,
      maxQueueSize: env.OTEL_BSP_MAX_QUEUE_SIZE,
      maxExportBatchSize: env.OTEL_BSP_MAX_EXPORT_BATCH_SIZE,
      scheduleDelayMs: env.OTEL_BSP_SCHEDULE_DELAY,
      exportTimeoutMs: env.OTEL_BSP_EXPORT_TIMEOUT,
    },
  };
  //

};

