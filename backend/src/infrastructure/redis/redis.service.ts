import { Injectable, Logger, OnApplicationShutdown, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { createLock, IoredisAdapter, LockAcquisitionError, type CreateLockConfig, type Lock } from 'redlock-universal';
import { describeError } from '../../common/describe-error.js';
import { monotonicSeconds } from '../observe/metrics/metrics.constants.js';
import { MetricsService } from '../observe/metrics/metrics.service.js';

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

  constructor(
    config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    this.client = new Redis({
      host: config.getOrThrow<string>('redis.host'),
      port: config.getOrThrow<number>('redis.port'),
      password: config.getOrThrow<string>('redis.password'),
      db: config.getOrThrow<number>('redis.db'),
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
    await this.recordRedis('ping', () => this.client.ping());
  }

  /** Creates a short-lived lock. Locks are an efficiency aid; PostgreSQL stays authoritative. */
  createLock(key: string, ttlMs: number, options: Omit<CreateLockConfig, 'adapter' | 'key' | 'ttl'> = {}): Lock {
    if (!Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_LOCK_TTL_MS) {
      throw new RangeError(`Lock TTL must be between 1 and ${MAX_LOCK_TTL_MS} ms`);
    }
    const lock = createLock({ ...options, adapter: this.lockAdapter, key, ttl: ttlMs });
    const acquire = lock.acquire.bind(lock);
    lock.acquire = async () => {
      const started = monotonicSeconds();
      try {
        const handle = await acquire();
        this.metrics?.recordLock('acquired', Math.max(0, monotonicSeconds() - started));
        return handle;
      } catch (error) {
        const outcome = error instanceof LockAcquisitionError ? 'contention' : 'failure';
        this.metrics?.recordLock(outcome, Math.max(0, monotonicSeconds() - started));
        throw error;
      }
    };
    return lock;
  }

  /** Fixed-window rate limiter. Returns false once `limit` hits were used in the current window. */
  async consumeRateLimit(key: string, limit: number, windowMs: number): Promise<boolean> {
    const count = Number(await this.recordRedis('rate_limit', () => this.client.eval(RATE_LIMIT_SCRIPT, 1, `ratelimit:${key}`, windowMs)));
    return count <= limit;
  }

  async recordRedis<T>(operation: string, run: () => Promise<T>): Promise<T> {
    const started = monotonicSeconds();
    try {
      const result = await run();
      this.metrics?.recordRedisOperation(operation, 'success', Math.max(0, monotonicSeconds() - started));
      return result;
    } catch (error) {
      this.metrics?.recordRedisOperation(operation, 'failure', Math.max(0, monotonicSeconds() - started));
      throw error;
    }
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
