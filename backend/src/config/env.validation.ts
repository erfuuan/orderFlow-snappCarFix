import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

// src/config and dist/config sit at the same depth below the repository root.
export const ENV_FILE = resolve(import.meta.dirname, '../../../.env');

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(0).max(65535).default(3000),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    CORS_ORIGINS: z
      .string()
      .optional()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      ),
    POSTGRES_HOST: z.string().min(1),
    POSTGRES_PORT: z.coerce.number().int().min(1).max(65535),
    POSTGRES_USER: z.string().min(1),
    POSTGRES_PASSWORD: z.string().min(1),
    POSTGRES_DB: z.string().min(1),
    POSTGRES_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
    POSTGRES_POOL_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600_000).default(10_000),
    POSTGRES_POOL_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(5000),
    REDIS_HOST: z.string().min(1),
    REDIS_PORT: z.coerce.number().int().min(1).max(65535),
    REDIS_PASSWORD: z.string().min(1),
    REDIS_DB: z.coerce.number().int().min(0).max(15).default(0),
    ORDER_CREATE_RATE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(30),
    ORDER_CREATE_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
    JWT_SECRET: z
      .string()
      .min(32, 'must be at least 32 characters')
      .refine((value) => value !== 'change-me', { message: 'must be a strong secret' }),
    JWT_EXPIRES_IN: z
      .string()
      .regex(/^\d+[smhd]$/, 'must be a duration such as 24h')
      .refine((value) => jwtExpiresInMs(value) <= 7 * 24 * 60 * 60 * 1000, {
        message: 'must be at most 7d',
      })
      .default('24h'),
    AUTH_LOGIN_RATE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(10),
    AUTH_SIGNUP_RATE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(5),
    AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
    DEMO_CUSTOMER_PHONE: z
      .string()
      .regex(/^\+?\d{8,15}$/)
      .optional(),
    DEMO_CUSTOMER_PASSWORD: z.string().min(8).max(128).optional(),
    RABBITMQ_HOST: z.string().min(1),
    RABBITMQ_PORT: z.coerce.number().int().min(1).max(65535),
    RABBITMQ_USER: z.string().min(1),
    RABBITMQ_PASSWORD: z.string().min(1),
    RABBITMQ_VHOST: z.string().min(1).default('/'),
    RABBITMQ_PREFETCH: z.coerce.number().int().min(1).max(65535).default(10),
    PAYMENT_CONSUMER_PREFETCH: z.coerce.number().int().min(1).max(65535).default(10),
    PAYMENT_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5000),
    PAYMENT_PROCESSING_LEASE_MS: z.coerce.number().int().min(1000).max(600_000).default(60_000),
    PAYMENT_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(5),
    PAYMENT_RETRY_DELAY_MS: z.coerce.number().int().min(100).max(600_000).default(10_000),
    PAYMENT_RETRY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(5),
    PAYMENT_RECOVERY_CRON_EXPRESSION: z
      .string()
      .min(1)
      .refine((value) => value.trim().split(/\s+/).length === 5 || value.trim().split(/\s+/).length === 6, {
        message: 'must be a 5- or 6-field cron expression',
      })
      .default('*/10 * * * * *'),
    PAYMENT_RECOVERY_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(100),
    PAYMENT_RECOVERY_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
    PAYMENT_RECONCILIATION_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(5),
    PAYMENT_RECONCILIATION_BASE_DELAY_MS: z.coerce.number().int().min(1).max(600_000).default(10_000),
    PAYMENT_RECONCILIATION_MAX_DELAY_MS: z.coerce.number().int().min(1).max(3_600_000).default(60_000),
    PAYMENT_LOCK_TTL_MS: z.coerce.number().int().min(1).max(60_000).default(15_000),
    PAYMENT_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
    PAYMENT_SIMULATION_SUCCESS_RATE: z.coerce.number().int().min(0).max(100).default(80),
    PAYMENT_SIMULATION_FAILURE_RATE: z.coerce.number().int().min(0).max(100).default(15),
    PAYMENT_SIMULATION_TIMEOUT_RATE: z.coerce.number().int().min(0).max(100).default(5),
    FULFILLMENT_CONSUMER_PREFETCH: z.coerce.number().int().min(1).max(65535).default(20),
    FULFILLMENT_PROCESSING_LEASE_MS: z.coerce.number().int().min(1000).max(600_000).default(30_000),
    FULFILLMENT_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(3),
    FULFILLMENT_RETRY_BASE_DELAY_MS: z.coerce.number().int().min(1).max(600_000).default(5000),
    FULFILLMENT_RETRY_MAX_DELAY_MS: z.coerce.number().int().min(1).max(3_600_000).default(60_000),
    FULFILLMENT_TRANSPORT_RETRY_DELAY_MS: z.coerce.number().int().min(100).max(600_000).default(10_000),
    FULFILLMENT_TRANSPORT_MAX_RETRIES: z.coerce.number().int().min(1).max(100).default(5),
    FULFILLMENT_RECOVERY_CRON_EXPRESSION: z
      .string()
      .min(1)
      .refine((value) => value.trim().split(/\s+/).length === 5 || value.trim().split(/\s+/).length === 6, {
        message: 'must be a 5- or 6-field cron expression',
      })
      .default('*/10 * * * * *'),
    FULFILLMENT_RECOVERY_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(100),
    FULFILLMENT_RECOVERY_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
    FULFILLMENT_LOCK_TTL_MS: z.coerce.number().int().min(1).max(60_000).default(15_000),
    FULFILLMENT_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
    PHYSICAL_RECOVERY_ENABLED: z
      .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
      .default('false')
      .transform((value) => value === true || value === 'true' || value === '1'),
    FULFILLMENT_PENDING_RECOVERY_GRACE_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
    FULFILLMENT_PENDING_RECOVERY_MAX_OUTBOX_EVENTS: z.coerce.number().int().min(1).max(20).default(4),
    MANUAL_RETRY_ADDITIONAL_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(3),
    MANUAL_RETRY_MAX_TOTAL_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(12),
    OUTBOX_CRON_EXPRESSION: z
      .string()
      .min(1)
      .refine((value) => value.trim().split(/\s+/).length === 5 || value.trim().split(/\s+/).length === 6, {
        message: 'must be a 5- or 6-field cron expression',
      })
      .default('*/1 * * * * *'),
    OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(100),
    OUTBOX_PUBLISH_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(10),
    OUTBOX_LEASE_DURATION_MS: z.coerce.number().int().min(1000).max(600_000).default(60_000),
    OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(10),
    OUTBOX_RETRY_BASE_DELAY_MS: z.coerce.number().int().min(1).max(600_000).default(1000),
    OUTBOX_RETRY_MAX_DELAY_MS: z.coerce.number().int().min(1).max(3_600_000).default(60_000),
    OUTBOX_PUBLISH_CONFIRM_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5000),
    OUTBOX_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
    OBSERVE_APP_KEY: z.string().min(1).optional(),
    OBSERVE_APP_SECRET: z.string().min(1).optional(),
    OBSERVE_SERVICE_ID: z.string().min(1).default('orderflow'),
    METRICS_ENABLED: z
      .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
      .default('true')
      .transform((value) => value === true || value === 'true' || value === '1'),
    METRICS_HOST: z.string().min(1).default('127.0.0.1'),
    METRICS_PORT: z.coerce.number().int().min(0).max(65535).optional(),
    METRICS_SNAPSHOT_INTERVAL_MS: z.coerce.number().int().min(1000).max(300_000).default(15_000),
    TRACING_ENABLED: z
      .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
      .default('true')
      .transform((value) => value === true || value === 'true' || value === '1'),
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: z.string().url().default('http://127.0.0.1:4318/v1/traces'),
    OTEL_TRACES_SAMPLER: z
      .enum(['parentbased_traceidratio', 'traceidratio', 'always_on', 'always_off', 'parentbased_always_on'])
      .default('parentbased_traceidratio'),
    OTEL_TRACES_SAMPLER_ARG: z.coerce.number().min(0).max(1).default(1),
    OTEL_EXPORTER_OTLP_TIMEOUT: z.coerce.number().int().min(100).max(60_000).default(5000),
    OTEL_BSP_MAX_QUEUE_SIZE: z.coerce.number().int().min(1).max(65_536).default(2048),
    OTEL_BSP_MAX_EXPORT_BATCH_SIZE: z.coerce.number().int().min(1).max(65_536).default(512),
    OTEL_BSP_SCHEDULE_DELAY: z.coerce.number().int().min(100).max(60_000).default(1000),
    OTEL_BSP_EXPORT_TIMEOUT: z.coerce.number().int().min(100).max(60_000).default(5000),
  })
  .refine((env) => env.OTEL_BSP_MAX_EXPORT_BATCH_SIZE <= env.OTEL_BSP_MAX_QUEUE_SIZE, {
    message: 'OTEL_BSP_MAX_EXPORT_BATCH_SIZE must be less than or equal to OTEL_BSP_MAX_QUEUE_SIZE',
    path: ['OTEL_BSP_MAX_EXPORT_BATCH_SIZE'],
  })
  .refine((env) => Boolean(env.OBSERVE_APP_KEY) === Boolean(env.OBSERVE_APP_SECRET), {
    message: 'OBSERVE_APP_KEY and OBSERVE_APP_SECRET must both be set or both be empty',
    path: ['OBSERVE_APP_SECRET'],
  })
  .refine((env) => Boolean(env.DEMO_CUSTOMER_PHONE) === Boolean(env.DEMO_CUSTOMER_PASSWORD), {
    message: 'DEMO_CUSTOMER_PHONE and DEMO_CUSTOMER_PASSWORD must both be set or both be empty',
    path: ['DEMO_CUSTOMER_PASSWORD'],
  })
  .refine((env) => env.OUTBOX_PUBLISH_CONCURRENCY <= env.OUTBOX_BATCH_SIZE, {
    message: 'OUTBOX_PUBLISH_CONCURRENCY must be less than or equal to OUTBOX_BATCH_SIZE',
    path: ['OUTBOX_PUBLISH_CONCURRENCY'],
  })
  .refine((env) => env.OUTBOX_LEASE_DURATION_MS > env.OUTBOX_PUBLISH_CONFIRM_TIMEOUT_MS, {
    message: 'OUTBOX_LEASE_DURATION_MS must be greater than OUTBOX_PUBLISH_CONFIRM_TIMEOUT_MS',
    path: ['OUTBOX_LEASE_DURATION_MS'],
  })
  .refine((env) => env.OUTBOX_RETRY_BASE_DELAY_MS <= env.OUTBOX_RETRY_MAX_DELAY_MS, {
    message: 'OUTBOX_RETRY_BASE_DELAY_MS must be less than or equal to OUTBOX_RETRY_MAX_DELAY_MS',
    path: ['OUTBOX_RETRY_BASE_DELAY_MS'],
  })
  .refine((env) => env.OUTBOX_SHUTDOWN_TIMEOUT_MS >= env.OUTBOX_PUBLISH_CONFIRM_TIMEOUT_MS, {
    message: 'OUTBOX_SHUTDOWN_TIMEOUT_MS must be greater than or equal to OUTBOX_PUBLISH_CONFIRM_TIMEOUT_MS',
    path: ['OUTBOX_SHUTDOWN_TIMEOUT_MS'],
  })
  .refine(
    (env) =>
      env.PAYMENT_SIMULATION_SUCCESS_RATE + env.PAYMENT_SIMULATION_FAILURE_RATE + env.PAYMENT_SIMULATION_TIMEOUT_RATE ===
      100,
    {
      message: 'PAYMENT_SIMULATION_SUCCESS_RATE, PAYMENT_SIMULATION_FAILURE_RATE and PAYMENT_SIMULATION_TIMEOUT_RATE must sum to 100',
      path: ['PAYMENT_SIMULATION_SUCCESS_RATE'],
    },
  )
  .refine((env) => env.PAYMENT_PROCESSING_LEASE_MS > env.PAYMENT_PROVIDER_TIMEOUT_MS, {
    message: 'PAYMENT_PROCESSING_LEASE_MS must be greater than PAYMENT_PROVIDER_TIMEOUT_MS',
    path: ['PAYMENT_PROCESSING_LEASE_MS'],
  })
  .refine((env) => env.PAYMENT_RECOVERY_CONCURRENCY <= env.PAYMENT_RECOVERY_BATCH_SIZE, {
    message: 'PAYMENT_RECOVERY_CONCURRENCY must be less than or equal to PAYMENT_RECOVERY_BATCH_SIZE',
    path: ['PAYMENT_RECOVERY_CONCURRENCY'],
  })
  .refine((env) => env.PAYMENT_RECONCILIATION_BASE_DELAY_MS <= env.PAYMENT_RECONCILIATION_MAX_DELAY_MS, {
    message: 'PAYMENT_RECONCILIATION_BASE_DELAY_MS must be less than or equal to PAYMENT_RECONCILIATION_MAX_DELAY_MS',
    path: ['PAYMENT_RECONCILIATION_BASE_DELAY_MS'],
  })
  .refine((env) => env.PAYMENT_SHUTDOWN_TIMEOUT_MS >= env.PAYMENT_PROVIDER_TIMEOUT_MS, {
    message: 'PAYMENT_SHUTDOWN_TIMEOUT_MS must be greater than or equal to PAYMENT_PROVIDER_TIMEOUT_MS',
    path: ['PAYMENT_SHUTDOWN_TIMEOUT_MS'],
  })
  .refine((env) => env.FULFILLMENT_RECOVERY_CONCURRENCY <= env.FULFILLMENT_RECOVERY_BATCH_SIZE, {
    message: 'FULFILLMENT_RECOVERY_CONCURRENCY must be less than or equal to FULFILLMENT_RECOVERY_BATCH_SIZE',
    path: ['FULFILLMENT_RECOVERY_CONCURRENCY'],
  })
  .refine((env) => env.FULFILLMENT_RETRY_BASE_DELAY_MS <= env.FULFILLMENT_RETRY_MAX_DELAY_MS, {
    message: 'FULFILLMENT_RETRY_BASE_DELAY_MS must be less than or equal to FULFILLMENT_RETRY_MAX_DELAY_MS',
    path: ['FULFILLMENT_RETRY_BASE_DELAY_MS'],
  })
  .refine((env) => env.MANUAL_RETRY_ADDITIONAL_ATTEMPTS <= env.MANUAL_RETRY_MAX_TOTAL_ATTEMPTS, {
    message: 'MANUAL_RETRY_ADDITIONAL_ATTEMPTS must be less than or equal to MANUAL_RETRY_MAX_TOTAL_ATTEMPTS',
    path: ['MANUAL_RETRY_ADDITIONAL_ATTEMPTS'],
  });

export type AppEnv = z.infer<typeof envSchema>;

function jwtExpiresInMs(value: string): number {
  const amount = Number(value.slice(0, -1));
  const unit = value.slice(-1);
  if (unit === 's') return amount * 1000;
  if (unit === 'm') return amount * 60_000;
  if (unit === 'h') return amount * 3_600_000;
  return amount * 86_400_000;
}

export function validateEnv(config: Record<string, unknown>): AppEnv {
  // Empty values fall back to defaults, or fail validation when required.
  const input = Object.fromEntries(
    Object.entries(config).filter(([, value]) => value !== undefined && value !== ''),
  );
  const parsed = envSchema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}

/** Loads the root `.env` file when present. Real environment variables take precedence. */
export function loadEnvFile(): void {
  if (existsSync(ENV_FILE)) {
    process.loadEnvFile(ENV_FILE);
  }
}

export function loadEnv(): AppEnv {
  loadEnvFile();
  return validateEnv(process.env);
}
