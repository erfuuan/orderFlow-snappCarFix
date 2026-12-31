import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      ORDER_CREATE_RATE_LIMIT: '500',
      JWT_SECRET: 'e2e-jwt-secret-value-32-characters',
      JWT_EXPIRES_IN: '24h',
      AUTH_LOGIN_RATE_LIMIT: '500',
      AUTH_SIGNUP_RATE_LIMIT: '500',
      POSTGRES_DB: 'orderflow_e2e',
      RABBITMQ_VHOST: 'orderflow-e2e',
      REDIS_DB: '1',
      PHYSICAL_RECOVERY_ENABLED: 'false',
      METRICS_ENABLED: 'false',
      TRACING_ENABLED: 'false',
      MANUAL_RETRY_ADDITIONAL_ATTEMPTS: '3',
      MANUAL_RETRY_MAX_TOTAL_ATTEMPTS: '12',
    },
    globalSetup: ['./test/e2e-global-setup.ts'],
    setupFiles: ['./test/e2e-env.ts'],
    testTimeout: 20000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
});
