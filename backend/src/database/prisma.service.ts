import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { describeError } from '../common/describe-error.js';
import { PrismaClient } from './generated/client.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(PrismaService.name);
  private readonly pool: Pool;

  constructor(config: ConfigService) {
    const pool = new Pool({
      host: config.getOrThrow<string>('postgres.host'),
      port: config.getOrThrow<number>('postgres.port'),
      user: config.getOrThrow<string>('postgres.user'),
      password: config.getOrThrow<string>('postgres.password'),
      database: config.getOrThrow<string>('postgres.database'),
      max: config.getOrThrow<number>('postgres.poolMax'),
      idleTimeoutMillis: config.getOrThrow<number>('postgres.poolIdleTimeoutMs'),
      connectionTimeoutMillis: config.getOrThrow<number>('postgres.poolConnectionTimeoutMs'),
    });
    super({
      adapter: new PrismaPg(pool, {
        onPoolError: (error: Error) => this.logger.error(`PostgreSQL pool error: ${describeError(error)}`),
        onConnectionError: (error) => this.logger.error(`PostgreSQL connection error: ${describeError(error)}`),
      }),
    });
    this.pool = pool;
  }

  getPoolStats(): { connections: number; idle: number; waiting: number; max: number; active: number } | null {
    const max = this.pool.options.max ?? 10;
    return {
      connections: this.pool.totalCount,
      idle: this.pool.idleCount,
      waiting: this.pool.waitingCount,
      max,
      active: Math.max(0, this.pool.totalCount - this.pool.idleCount),
    };
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    // The pool connects lazily; probe once so an outage is visible at startup.
    // The process keeps running and readiness reports the outage until it recovers.
    try {
      await this.ping();
      this.logger.log('Connected to PostgreSQL');
    } catch (error) {
      this.logger.error(`PostgreSQL is unavailable: ${describeError(error)}`);
    }
  }

  async ping(): Promise<void> {
    await this.$queryRaw`SELECT 1`;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
    await this.pool.end().catch(() => undefined);
    this.logger.log('Disconnected from PostgreSQL');
  }
}
