import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import pg from 'pg';

const backend = resolve(import.meta.dirname, '..');
const envFile = resolve(backend, '../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

// Match the application's default NODE_ENV when it is absent from the environment.
if ((process.env.NODE_ENV ?? 'development') !== 'development') process.exit(0);

const migrationRoot = resolve(backend, 'src/database/migrations');
const migrations = readdirSync(migrationRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(resolve(migrationRoot, entry.name, 'migration.sql')))
  .map((entry) => entry.name)
  .sort();

async function checkPendingMigrations() {
  const { POSTGRES_HOST, POSTGRES_PORT, POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB } = process.env;
  if (!POSTGRES_HOST || !POSTGRES_PORT || !POSTGRES_USER || !POSTGRES_PASSWORD || !POSTGRES_DB) {
    throw new Error('PostgreSQL configuration is incomplete; migration deployment was not started');
  }
  if (migrations.length === 0) throw new Error('No Prisma migrations found');

  const client = new pg.Client({
    host: POSTGRES_HOST,
    port: Number(POSTGRES_PORT),
    user: POSTGRES_USER,
    password: POSTGRES_PASSWORD,
    database: POSTGRES_DB,
    connectionTimeoutMillis: 5000,
  });
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    const { rows: tables } = await client.query(`
      SELECT tablename FROM pg_tables
      WHERE schemaname = current_schema() AND tablename <> '_prisma_migrations'
    `);
    const { rows: existingObjects } = await client.query(`
      SELECT EXISTS (
        SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = current_schema() AND t.typtype = 'e'
      ) OR EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = current_schema() AND p.prokind IN ('f', 'p')
      ) AS exists
    `);
    const { rows: historyTable } = await client.query(`
      SELECT to_regclass(format('%I.%I', current_schema(), '_prisma_migrations')) IS NOT NULL AS exists
    `);
    const history = historyTable[0].exists
      ? (await client.query('SELECT migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY started_at')).rows
      : [];
    await client.query('ROLLBACK');

    if ((tables.length > 0 || existingObjects[0].exists) && history.length === 0) {
      throw new Error('Database already has schema objects but no Prisma migration history; refusing to apply the initial migration');
    }
    const local = new Set(migrations);
    for (const row of history) {
      if (!local.has(row.migration_name)) {
        throw new Error(`Incompatible Prisma migration history: ${row.migration_name} is not in this repository`);
      }
      // An in-progress local migration may belong to another process. Prisma
      // distinguishes that from a failed migration after acquiring its lock.
      if (row.finished_at) {
        const sql = readFileSync(resolve(migrationRoot, row.migration_name, 'migration.sql'));
        const checksum = createHash('sha256').update(sql).digest('hex');
        if (checksum !== row.checksum) {
          throw new Error(`Prisma migration checksum mismatch: ${row.migration_name}`);
        }
      }
    }

    const applied = new Set(history.filter((row) => row.finished_at).map((row) => row.migration_name));
    const pending = migrations.filter((name) => !applied.has(name));
    for (const name of pending) {
      const sql = readFileSync(resolve(migrationRoot, name, 'migration.sql'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/--[^\n]*/g, '');
      if (/\b(?:DROP|TRUNCATE|RENAME)\b|\bDELETE\s+FROM\b|\bUPDATE\s+"?\w+"?\s+(?:AS\s+"?\w+"?\s+)?SET\b/i.test(sql) ||
          /\bALTER\s+(?:TABLE|TYPE)\b[\s\S]*?\bALTER\s+COLUMN\b/i.test(sql)) {
        throw new Error(`Pending migration ${name} contains potentially destructive SQL; review it manually before deployment`);
      }
    }
    return pending;
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}

try {
  const pending = await checkPendingMigrations();
  console.log(`Development migration preflight passed (${pending.length} pending)`);
  // Prisma's advisory migration lock serializes concurrent development processes.
  const prisma = resolve(backend, 'node_modules/.bin/prisma');
  const result = spawnSync(prisma, ['migrate', 'deploy'], { cwd: backend, stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`prisma migrate deploy failed with exit code ${result.status ?? 'unknown'}`);
} catch (error) {
  console.error(`Development migration deployment aborted: ${error.message}`);
  process.exitCode = 1;
}
