import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { createLock, IoredisAdapter, type CreateLockConfig, type Lock } from 'redlock-universal';
import { describeError } from '../../common/describe-error.js';

const MAX_LOCK_TTL_MS = 60_000;

// Increments the counter and starts its expiry window atomically.
const RATE_LIMIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return count
`;

@Injectable()
export class RedisService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RedisService.name);
  private readonly lockAdapter: IoredisAdapter;

  /** Shared client for caching and other direct Redis access. */
  readonly client: Redis;

  constructor(config: ConfigService) {
    this.client = new Redis({
      host: config.getOrThrow<string>('redis.host'),
      port: config.getOrThrow<number>('redis.port'),
      password: config.getOrThrow<string>('redis.password'),
      lazyConnect: true,
      connectTimeout: 5000,
      commandTimeout: 5000,
      maxRetriesPerRequest: 1,
      // Fail fast during an outage instead of replaying stale commands later.
      enableOfflineQueue: false,
      retryStrategy: (attempt) => Math.min(attempt * 500, 10_000),
    });
    this.lockAdapter = new IoredisAdapter(this.client, { keyPrefix: 'lock:' });

    this.client.on('ready', () => this.logger.log('Connected to Redis'));
    this.client.on('error', (error: Error) => this.logger.error(`Redis error: ${describeError(error)}`));
  }

  async onModuleInit(): Promise<void> {
    // Failures are logged by the error handler and retried in the background.
    await this.client.connect().catch(() => undefined);
  }

  async ping(): Promise<void> {
    await this.client.ping();
  }

  /** Creates a short-lived lock. Locks are an efficiency aid; PostgreSQL stays authoritative. */
  createLock(key: string, ttlMs: number, options: Omit<CreateLockConfig, 'adapter' | 'key' | 'ttl'> = {}): Lock {
    if (!Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_LOCK_TTL_MS) {
      throw new RangeError(`Lock TTL must be between 1 and ${MAX_LOCK_TTL_MS} ms`);
    }
    return createLock({ ...options, adapter: this.lockAdapter, key, ttl: ttlMs });
  }

  /** Fixed-window rate limiter. Returns false once `limit` hits were used in the current window. */
  async consumeRateLimit(key: string, limit: number, windowMs: number): Promise<boolean> {
    const count = Number(await this.client.eval(RATE_LIMIT_SCRIPT, 1, `ratelimit:${key}`, windowMs));
    return count <= limit;
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.client.status === 'ready') {
      await this.client.quit().catch(() => this.client.disconnect());
    } else {
      this.client.disconnect();
    }
    this.logger.log('Disconnected from Redis');
  }
}
