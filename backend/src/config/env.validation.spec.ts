import { validateEnv } from './env.validation.js';

const required = {
  POSTGRES_HOST: 'localhost',
  POSTGRES_PORT: '5432',
  POSTGRES_USER: 'user',
  POSTGRES_PASSWORD: 'pg-secret',
  POSTGRES_DB: 'db',
  REDIS_HOST: 'localhost',
  REDIS_PORT: '6379',
  REDIS_PASSWORD: 'redis-secret',
  RABBITMQ_HOST: 'localhost',
  RABBITMQ_PORT: '5672',
  RABBITMQ_USER: 'user',
  RABBITMQ_PASSWORD: 'mq-secret',
  JWT_SECRET: 'unit-test-jwt-secret-value-32chars',
};

describe('validateEnv', () => {
  it('applies defaults and converts types', () => {
    const env = validateEnv({ ...required, CORS_ORIGINS: 'http://a.test, http://b.test', OBSERVE_APP_KEY: '' });
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      PORT: 3000,
      POSTGRES_PORT: 5432,
      RABBITMQ_VHOST: '/',
      RABBITMQ_PREFETCH: 10,
      OUTBOX_BATCH_SIZE: 100,
      OUTBOX_PUBLISH_CONCURRENCY: 10,
      OUTBOX_LEASE_DURATION_MS: 60_000,
      OUTBOX_MAX_ATTEMPTS: 10,
      PAYMENT_CONSUMER_PREFETCH: 10,
      PAYMENT_PROVIDER_TIMEOUT_MS: 5000,
      PAYMENT_PROCESSING_LEASE_MS: 60_000,
      PAYMENT_MAX_ATTEMPTS: 5,
      PAYMENT_RETRY_DELAY_MS: 10_000,
      PAYMENT_RECOVERY_BATCH_SIZE: 100,
      PAYMENT_SIMULATION_SUCCESS_RATE: 80,
      FULFILLMENT_CONSUMER_PREFETCH: 20,
      FULFILLMENT_PROCESSING_LEASE_MS: 30_000,
      FULFILLMENT_MAX_ATTEMPTS: 3,
      FULFILLMENT_TRANSPORT_RETRY_DELAY_MS: 10_000,
      FULFILLMENT_RECOVERY_BATCH_SIZE: 100,
      ORDER_CREATE_RATE_LIMIT: 30,
      ORDER_CREATE_RATE_LIMIT_WINDOW_MS: 60_000,
      JWT_EXPIRES_IN: '24h',
      AUTH_LOGIN_RATE_LIMIT: 10,
      AUTH_SIGNUP_RATE_LIMIT: 5,
      AUTH_RATE_LIMIT_WINDOW_MS: 60_000,
      CORS_ORIGINS: ['http://a.test', 'http://b.test'],
    });
  });

  it.each(Object.keys(required))('requires %s', (key) => {
    expect(() => validateEnv({ ...required, [key]: '' })).toThrow(key);
  });

  it('rejects invalid values without echoing them', () => {
    expect(() => validateEnv({ ...required, PORT: 'leaky-value' })).toThrow(/PORT/);
    expect(() => validateEnv({ ...required, PORT: 'leaky-value' })).not.toThrow(/leaky-value/);
  });

  it('requires both Observe credentials together', () => {
    expect(() => validateEnv({ ...required, OBSERVE_APP_KEY: 'key' })).toThrow('OBSERVE_APP_SECRET');
  });

  it('requires a strong JWT secret', () => {
    expect(() => validateEnv({ ...required, JWT_SECRET: 'short-secret' })).toThrow(/JWT_SECRET/);
    expect(() => validateEnv({ ...required, JWT_SECRET: 'change-me' })).toThrow(/JWT_SECRET/);
  });

  it('requires both demonstration customer credentials together', () => {
    expect(() => validateEnv({ ...required, DEMO_CUSTOMER_PHONE: '09121234567' })).toThrow('DEMO_CUSTOMER_PASSWORD');
  });

  it('rejects incompatible outbox publisher settings', () => {
    expect(() => validateEnv({ ...required, OUTBOX_PUBLISH_CONCURRENCY: '20', OUTBOX_BATCH_SIZE: '10' })).toThrow(
      /OUTBOX_PUBLISH_CONCURRENCY/,
    );
    expect(() => validateEnv({ ...required, OUTBOX_LEASE_DURATION_MS: '1000', OUTBOX_PUBLISH_CONFIRM_TIMEOUT_MS: '5000' })).toThrow(
      /OUTBOX_LEASE_DURATION_MS/,
    );
  });

  it('rejects incompatible payment worker settings', () => {
    expect(() =>
      validateEnv({
        ...required,
        PAYMENT_SIMULATION_SUCCESS_RATE: '70',
        PAYMENT_SIMULATION_FAILURE_RATE: '15',
        PAYMENT_SIMULATION_TIMEOUT_RATE: '5',
      }),
    ).toThrow(/PAYMENT_SIMULATION_SUCCESS_RATE/);
    expect(() =>
      validateEnv({ ...required, PAYMENT_PROCESSING_LEASE_MS: '1000', PAYMENT_PROVIDER_TIMEOUT_MS: '5000' }),
    ).toThrow(/PAYMENT_PROCESSING_LEASE_MS/);
    expect(() =>
      validateEnv({ ...required, PAYMENT_RECOVERY_CONCURRENCY: '20', PAYMENT_RECOVERY_BATCH_SIZE: '10' }),
    ).toThrow(/PAYMENT_RECOVERY_CONCURRENCY/);
  });
});
