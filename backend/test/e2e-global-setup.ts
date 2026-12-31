import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadEnv } from '../src/config/env.validation.js';

const TEST_VHOST = 'orderflow-e2e';
const TEST_DB = 'orderflow_e2e';

function managementBaseUrl(env: ReturnType<typeof loadEnv>): string {
  const port = process.env.RABBITMQ_MANAGEMENT_PORT ?? '15672';
  return `http://${env.RABBITMQ_HOST}:${port}`;
}

async function managementRequest(
  env: ReturnType<typeof loadEnv>,
  method: string,
  path: string,
  body?: unknown,
): Promise<void> {
  const auth = Buffer.from(`${env.RABBITMQ_USER}:${env.RABBITMQ_PASSWORD}`).toString('base64');
  const response = await fetch(`${managementBaseUrl(env)}${path}`, {
    method,
    headers: {
      Authorization: `Basic ${auth}`,
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`RabbitMQ management ${method} ${path} failed: ${response.status} ${await response.text()}`);
  }
}

async function ensureTestDatabase(env: ReturnType<typeof loadEnv>): Promise<void> {
  const client = new pg.Client({
    host: env.POSTGRES_HOST,
    port: env.POSTGRES_PORT,
    user: env.POSTGRES_USER,
    password: env.POSTGRES_PASSWORD,
    database: env.POSTGRES_DB,
  });
  await client.connect();
  try {
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [TEST_DB]);
    if (existing.rowCount === 0) {
      await client.query(`CREATE DATABASE ${TEST_DB}`);
    }
  } finally {
    await client.end();
  }
}

export default async function setup(): Promise<void> {
  const env = loadEnv();
  process.env.RABBITMQ_VHOST = TEST_VHOST;
  const vhost = encodeURIComponent(TEST_VHOST);
  const user = encodeURIComponent(env.RABBITMQ_USER);
  await managementRequest(env, 'PUT', `/api/vhosts/${vhost}`);
  await managementRequest(env, 'PUT', `/api/permissions/${vhost}/${user}`, {
    configure: '.*',
    write: '.*',
    read: '.*',
  });

  await ensureTestDatabase(env);
  process.env.POSTGRES_DB = TEST_DB;
  process.env.REDIS_DB = '1';
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: process.env,
    stdio: 'inherit',
  });
}
