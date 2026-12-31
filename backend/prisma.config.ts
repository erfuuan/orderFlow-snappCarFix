import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'prisma/config';

const envFile = resolve(import.meta.dirname, '../.env');
if (existsSync(envFile)) {
  // Variables already present in the environment take precedence.
  process.loadEnvFile(envFile);
}

const {
  POSTGRES_HOST = 'localhost',
  POSTGRES_PORT = '5432',
  POSTGRES_USER = '',
  POSTGRES_PASSWORD = '',
  POSTGRES_DB = '',
} = process.env;

export default defineConfig({
  schema: 'src/database/schema.prisma',
  migrations: {
    path: 'src/database/migrations',
    seed: 'npx tsx src/database/seed.ts',
  },
  datasource: {
    // Left optional so `prisma generate` works without credentials (e.g. during image builds).
    url: POSTGRES_USER
      ? `postgresql://${encodeURIComponent(POSTGRES_USER)}:${encodeURIComponent(POSTGRES_PASSWORD)}@${POSTGRES_HOST}:${POSTGRES_PORT}/${encodeURIComponent(POSTGRES_DB)}`
      : undefined,
  },
});
