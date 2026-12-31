import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { describeError } from '../common/describe-error.js';
import { PrismaClient } from './generated/client.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(PrismaService.name);

  constructor(config: ConfigService) {
    super({
      adapter: new PrismaPg(
        {
          host: config.getOrThrow<string>('postgres.host'),
          port: config.getOrThrow<number>('postgres.port'),
          user: config.getOrThrow<string>('postgres.user'),
          password: config.getOrThrow<string>('postgres.password'),
          database: config.getOrThrow<string>('postgres.database'),
          connectionTimeoutMillis: 5000,
        },
        {
          onPoolError: (error: Error) => this.logger.error(`PostgreSQL pool error: ${describeError(error)}`),
          onConnectionError: (error) => this.logger.error(`PostgreSQL connection error: ${describeError(error)}`),
        },
      ),
    });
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
    this.logger.log('Disconnected from PostgreSQL');
  }
}
