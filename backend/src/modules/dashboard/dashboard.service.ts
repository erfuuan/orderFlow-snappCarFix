import { createHash } from 'node:crypto';
import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import {
  OrderItemStatus,
  OrderStatus,
  PaymentStatus,
  Prisma,
  ProductType,
} from '../../database/generated/client.js';
import { serializeMoney } from '../../common/money.js';
import { PrismaService } from '../../database/prisma.service.js';
import { RedisService } from '../../infrastructure/redis/redis.service.js';
import { MetricsService } from '../../infrastructure/observe/metrics/metrics.service.js';
import type { DashboardOverviewQueryDto, DashboardPeriod } from './dto/dashboard-overview-query.dto.js';
import type { DashboardOverviewResponseDto } from './dto/dashboard-overview-response.dto.js';

export const DASHBOARD_TIMEZONE = 'Asia/Tehran';
const CACHE_KEY_PREFIX = 'orderflow:dashboard:overview:v1:';
const CACHE_TTL_MIN_SECONDS = 60;
const CACHE_TTL_MAX_SECONDS = 180;
const REDIS_TIMEOUT_MS = 400;
const AGGREGATION_TIMEOUT_MS = 15_000;
const LOCK_TTL_MS = 20_000;
const LOCK_WAIT_MIN_MS = 40;
const LOCK_WAIT_MAX_MS = 80;
const LOCK_WAIT_BUDGET_MS = 18_000;
const MAX_CUSTOM_RANGE_MS = 365 * 24 * 60 * 60 * 1000;
const PRODUCT_TYPES: ProductType[] = [ProductType.DIGITAL, ProductType.SUBSCRIPTION, ProductType.PHYSICAL];
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export type ResolvedDashboardRange = {
  from: Date;
  to: Date;
  previousFrom: Date;
  previousTo: Date;
  timezone: typeof DASHBOARD_TIMEZONE;
  cacheHash: string;
};

type OrderSummaryRow = {
  total: number;
  completed: number;
  failed: number;
  previous_total: number;
  previous_completed: number;
  previous_failed: number;
};

type RevenueRow = {
  current_amount: bigint | number | string | null;
  previous_amount: bigint | number | string | null;
};

type TrendRow = {
  date: string;
  total: number;
  completed: number;
  failed: number;
};

type TypeCountRow = {
  product_type: ProductType;
  count: number;
};

type FulfillmentRow = {
  product_type: ProductType;
  status: OrderItemStatus;
  count: number;
};

@Injectable()
export class DashboardService {
  private readonly logger = new Logger(DashboardService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  async getOverview(query: DashboardOverviewQueryDto): Promise<DashboardOverviewResponseDto> {
    const started = Date.now();
    const range = resolveDashboardRange(query);
    const cacheKey = `${CACHE_KEY_PREFIX}${range.cacheHash}`;

    const cached = await this.readCache(cacheKey);
    if (cached.unavailable) {
      this.metrics?.recordCache('fallback');
      this.logRedisFallback(range, cached.error);
    }
    if (cached.value) {
      this.metrics?.recordCache('hit');
      this.logger.log({
        msg: 'Dashboard cache hit',
        context: DashboardService.name,
        durationMs: Date.now() - started,
        cacheHit: true,
        from: range.from.toISOString(),
        to: range.to.toISOString(),
      });
      return cached.value;
    }

    this.metrics?.recordCache('miss');
    this.logger.log({
      msg: 'Dashboard cache miss',
      context: DashboardService.name,
      durationMs: Date.now() - started,
      cacheHit: false,
      from: range.from.toISOString(),
      to: range.to.toISOString(),
    });

    let lock = await this.tryAcquireLock(cacheKey);
    try {
      if (lock) {
        const raced = await this.readCache(cacheKey);
        if (raced.value) return raced.value;
      } else {
        const waited = await this.waitForCache(cacheKey);
        if (waited) return waited;
        lock = await this.tryAcquireLock(cacheKey);
        if (lock) {
          const raced = await this.readCache(cacheKey);
          if (raced.value) return raced.value;
        } else {
          const latest = await this.readCache(cacheKey);
          if (latest.value) return latest.value;
          if (!latest.unavailable) {
            const late = await this.waitForCache(cacheKey, 2_000);
            if (late) return late;
          }
        }
      }

      const aggregationStarted = Date.now();
      try {
        const overview = await this.aggregate(range);
        this.logger.log({
          msg: 'Dashboard aggregation completed',
          context: DashboardService.name,
          durationMs: Date.now() - aggregationStarted,
          cacheHit: false,
          from: range.from.toISOString(),
          to: range.to.toISOString(),
        });
        await this.writeCache(cacheKey, overview, range);
        return overview;
      } catch (error) {
        this.logger.error({
          msg: 'Dashboard database query failed',
          context: DashboardService.name,
          durationMs: Date.now() - aggregationStarted,
          cacheHit: false,
          from: range.from.toISOString(),
          to: range.to.toISOString(),
          err: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    } finally {
      await lock?.release();
    }
  }

  private async aggregate(range: ResolvedDashboardRange): Promise<DashboardOverviewResponseDto> {
    return this.prisma.$transaction(
      async (tx) => {
        const summaryRows = await tx.$queryRaw<OrderSummaryRow[]>`
          SELECT
            COUNT(*) FILTER (WHERE created_at >= ${range.from} AND created_at < ${range.to})::int AS total,
            COUNT(*) FILTER (
              WHERE created_at >= ${range.from} AND created_at < ${range.to} AND status = ${OrderStatus.COMPLETED}::order_status
            )::int AS completed,
            COUNT(*) FILTER (
              WHERE created_at >= ${range.from} AND created_at < ${range.to} AND status = ${OrderStatus.FAILED}::order_status
            )::int AS failed,
            COUNT(*) FILTER (WHERE created_at >= ${range.previousFrom} AND created_at < ${range.previousTo})::int AS previous_total,
            COUNT(*) FILTER (
              WHERE created_at >= ${range.previousFrom} AND created_at < ${range.previousTo} AND status = ${OrderStatus.COMPLETED}::order_status
            )::int AS previous_completed,
            COUNT(*) FILTER (
              WHERE created_at >= ${range.previousFrom} AND created_at < ${range.previousTo} AND status = ${OrderStatus.FAILED}::order_status
            )::int AS previous_failed
          FROM orders
          WHERE created_at >= ${range.previousFrom} AND created_at < ${range.to}
        `;

        const revenueRows = await tx.$queryRaw<RevenueRow[]>`
          SELECT
            COALESCE(SUM(amount) FILTER (
              WHERE status = ${PaymentStatus.SUCCEEDED}::payment_status
                AND paid_at >= ${range.from}
                AND paid_at < ${range.to}
            ), 0) AS current_amount,
            COALESCE(SUM(amount) FILTER (
              WHERE status = ${PaymentStatus.SUCCEEDED}::payment_status
                AND paid_at >= ${range.previousFrom}
                AND paid_at < ${range.previousTo}
            ), 0) AS previous_amount
          FROM payments
          WHERE status = ${PaymentStatus.SUCCEEDED}::payment_status
            AND paid_at >= ${range.previousFrom}
            AND paid_at < ${range.to}
        `;

        const trendRows = await tx.$queryRaw<TrendRow[]>`
          SELECT
            to_char((created_at AT TIME ZONE ${DASHBOARD_TIMEZONE})::date, 'YYYY-MM-DD') AS date,
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status = ${OrderStatus.COMPLETED}::order_status)::int AS completed,
            COUNT(*) FILTER (WHERE status = ${OrderStatus.FAILED}::order_status)::int AS failed
          FROM orders
          WHERE created_at >= ${range.from} AND created_at < ${range.to}
          GROUP BY 1
          ORDER BY 1
        `;

        const typeRows = await tx.$queryRaw<TypeCountRow[]>`
          SELECT oi.product_type, COUNT(*)::int AS count
          FROM order_items oi
          INNER JOIN orders o ON o.id = oi.order_id
          WHERE o.created_at >= ${range.from} AND o.created_at < ${range.to}
          GROUP BY oi.product_type
        `;

        const fulfillmentRows = await tx.$queryRaw<FulfillmentRow[]>`
          SELECT oi.product_type, oi.status, COUNT(*)::int AS count
          FROM order_items oi
          INNER JOIN orders o ON o.id = oi.order_id
          WHERE o.created_at >= ${range.from} AND o.created_at < ${range.to}
          GROUP BY oi.product_type, oi.status
        `;

        const recentOrders = await tx.order.findMany({
          where: { createdAt: { gte: range.from, lt: range.to } },
          select: {
            id: true,
            status: true,
            totalAmount: true,
            createdAt: true,
            customer: { select: { id: true, firstName: true, lastName: true } },
            payment: { select: { status: true } },
            orderItems: { select: { productType: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 10,
        });

        const summary = summaryRows[0] ?? {
          total: 0,
          completed: 0,
          failed: 0,
          previous_total: 0,
          previous_completed: 0,
          previous_failed: 0,
        };
        const revenue = revenueRows[0] ?? { current_amount: 0, previous_amount: 0 };
        const currentRevenue = asBigInt(revenue.current_amount);
        const previousRevenue = asBigInt(revenue.previous_amount);

        return {
          period: {
            from: range.from.toISOString(),
            to: range.to.toISOString(),
            timezone: range.timezone,
          },
          summary: {
            totalRevenue: {
              value: serializeMoney(currentRevenue),
              previousValue: serializeMoney(previousRevenue),
              changePercentage: calculateChangePercentage(currentRevenue, previousRevenue),
            },
            totalOrders: countMetric(summary.total, summary.previous_total),
            completedOrders: countMetric(summary.completed, summary.previous_completed),
            failedOrders: countMetric(summary.failed, summary.previous_failed),
          },
          orderTrend: fillTrendDays(range.from, range.to, trendRows),
          itemTypeDistribution: buildDistribution(typeRows),
          fulfillmentStats: buildFulfillment(fulfillmentRows),
          recentOrders: recentOrders.map((order) => ({
            id: order.id,
            customer: order.customer,
            productTypes: uniqueProductTypes(order.orderItems.map((item) => item.productType)),
            itemCount: order.orderItems.length,
            totalAmount: serializeMoney(order.totalAmount),
            status: order.status,
            paymentStatus: order.payment?.status ?? null,
            createdAt: order.createdAt.toISOString(),
          })),
          generatedAt: new Date().toISOString(),
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 5_000,
        timeout: AGGREGATION_TIMEOUT_MS,
      },
    );
  }

  private async readCache(
    cacheKey: string,
  ): Promise<{ value: DashboardOverviewResponseDto | null; unavailable: boolean; error?: string }> {
    try {
      const raw = await this.redis.recordRedis('get', () => withTimeout(this.redis.client.get(cacheKey), REDIS_TIMEOUT_MS));
      if (!raw) return { value: null, unavailable: false };
      return { value: parseCachedOverview(raw), unavailable: false };
    } catch (error) {
      return {
        value: null,
        unavailable: true,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private logRedisFallback(range: ResolvedDashboardRange, error?: string): void {
    this.logger.warn({
      msg: 'Dashboard Redis fallback',
      context: DashboardService.name,
      durationMs: 0,
      cacheHit: false,
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      err: error,
    });
  }

  private async writeCache(
    cacheKey: string,
    overview: DashboardOverviewResponseDto,
    range: ResolvedDashboardRange,
  ): Promise<void> {
    const ttl = randomCacheTtlSeconds();
    try {
      await this.redis.recordRedis('set', () =>
        withTimeout(this.redis.client.set(cacheKey, JSON.stringify(overview), 'EX', ttl), REDIS_TIMEOUT_MS),
      );
    } catch (error) {
      this.metrics?.recordCache('fallback');
      this.logger.warn({
        msg: 'Dashboard Redis fallback',
        context: DashboardService.name,
        durationMs: 0,
        cacheHit: false,
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        err: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async tryAcquireLock(cacheKey: string): Promise<{ release: () => Promise<void> } | null> {
    try {
      const lock = this.redis.createLock(`dashboard:overview:${cacheKey.slice(CACHE_KEY_PREFIX.length)}`, LOCK_TTL_MS, {
        retryAttempts: 0,
      });
      const acquirePromise = lock.acquire();
      try {
        const handle = await withTimeout(acquirePromise, REDIS_TIMEOUT_MS);
        return {
          release: async () => {
            await withTimeout(lock.release(handle), REDIS_TIMEOUT_MS).catch(() => undefined);
          },
        };
      } catch {
        void acquirePromise
          .then((handle) => lock.release(handle))
          .catch(() => undefined);
        return null;
      }
    } catch {
      return null;
    }
  }

  private async waitForCache(
    cacheKey: string,
    budgetMs = LOCK_WAIT_BUDGET_MS,
  ): Promise<DashboardOverviewResponseDto | null> {
    const deadline = Date.now() + budgetMs;
    while (Date.now() < deadline) {
      await sleep(jitterWaitMs());
      const cached = await this.readCache(cacheKey);
      if (cached.value) return cached.value;
      if (cached.unavailable) return null;
    }
    return null;
  }
}

export function resolveDashboardRange(query: DashboardOverviewQueryDto, now = new Date()): ResolvedDashboardRange {
  const hasFrom = Boolean(query.from);
  const hasTo = Boolean(query.to);
  if (hasFrom !== hasTo) {
    throw new BadRequestException('Custom date ranges require both from and to');
  }
  if ((hasFrom || hasTo) && query.period) {
    throw new BadRequestException('period cannot be combined with a custom from/to range');
  }

  let from: Date;
  let to: Date;
  if (hasFrom && hasTo && query.from && query.to) {
    from = parseBoundary(query.from, 'from');
    to = parseBoundary(query.to, 'to');
  } else {
    const period = query.period ?? '7d';
    const days = periodDays(period);
    const today = formatYmdInZone(now, DASHBOARD_TIMEZONE);
    const startYmd = addCalendarDays(today, -(days - 1));
    const endYmd = addCalendarDays(today, 1);
    from = zonedMidnightUtc(startYmd, DASHBOARD_TIMEZONE);
    to = zonedMidnightUtc(endYmd, DASHBOARD_TIMEZONE);
  }

  if (!(from.getTime() < to.getTime())) {
    throw new BadRequestException('from must be earlier than to');
  }
  if (to.getTime() - from.getTime() > MAX_CUSTOM_RANGE_MS) {
    throw new BadRequestException('Custom date ranges cannot exceed 365 days');
  }

  const duration = to.getTime() - from.getTime();
  const previousTo = from;
  const previousFrom = new Date(from.getTime() - duration);
  const cacheHash = createHash('sha256')
    .update(`${from.toISOString()}|${to.toISOString()}|${DASHBOARD_TIMEZONE}`)
    .digest('hex');

  return { from, to, previousFrom, previousTo, timezone: DASHBOARD_TIMEZONE, cacheHash };
}

export function calculateChangePercentage(current: bigint | number, previous: bigint | number): number | null {
  const currentValue = typeof current === 'bigint' ? current : BigInt(current);
  const previousValue = typeof previous === 'bigint' ? previous : BigInt(previous);
  if (currentValue === 0n && previousValue === 0n) return 0;
  if (previousValue === 0n) return currentValue > 0n ? null : 0;
  const hundredths = roundDiv((currentValue - previousValue) * 10_000n, previousValue);
  return Number(hundredths) / 100;
}

export function randomCacheTtlSeconds(random: () => number = Math.random): number {
  return CACHE_TTL_MIN_SECONDS + Math.floor(random() * (CACHE_TTL_MAX_SECONDS - CACHE_TTL_MIN_SECONDS + 1));
}

function countMetric(value: number, previousValue: number) {
  return {
    value,
    previousValue,
    changePercentage: calculateChangePercentage(value, previousValue),
  };
}

function parseBoundary(value: string, field: 'from' | 'to'): Date {
  if (DATE_ONLY.test(value)) return zonedMidnightUtc(value, DASHBOARD_TIMEZONE);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(`${field} must be a valid ISO 8601 date`);
  }
  return parsed;
}

function periodDays(period: DashboardPeriod): number {
  if (period === '30d') return 30;
  if (period === '90d') return 90;
  return 7;
}

function fillTrendDays(from: Date, to: Date, rows: TrendRow[]): TrendRow[] {
  const counts = new Map(rows.map((row) => [row.date, row]));
  const days: TrendRow[] = [];
  let cursor = formatYmdInZone(from, DASHBOARD_TIMEZONE);
  const endExclusive = formatYmdInZone(new Date(to.getTime() - 1), DASHBOARD_TIMEZONE);
  while (cursor <= endExclusive) {
    const row = counts.get(cursor);
    days.push(row ?? { date: cursor, total: 0, completed: 0, failed: 0 });
    cursor = addCalendarDays(cursor, 1);
  }
  return days;
}

function buildDistribution(rows: TypeCountRow[]) {
  const counts = new Map(rows.map((row) => [row.product_type, row.count]));
  const items = PRODUCT_TYPES.map((type) => ({ type, count: counts.get(type) ?? 0, percentage: 0 }));
  const totalItems = items.reduce((sum, item) => sum + item.count, 0);
  for (const item of items) {
    item.percentage = totalItems === 0 ? 0 : roundPercent((item.count / totalItems) * 100);
  }
  return { totalItems, items };
}

function buildFulfillment(rows: FulfillmentRow[]) {
  return PRODUCT_TYPES.map((type) => {
    const typed = rows.filter((row) => row.product_type === type);
    const countOf = (status: OrderItemStatus) => typed.find((row) => row.status === status)?.count ?? 0;
    const completed = countOf(OrderItemStatus.COMPLETED);
    const failed = countOf(OrderItemStatus.FAILED);
    const pending = countOf(OrderItemStatus.PENDING);
    const processing = countOf(OrderItemStatus.PROCESSING);
    const retryPending = countOf(OrderItemStatus.RETRY_PENDING);
    const cancelled = countOf(OrderItemStatus.CANCELLED);
    const total = completed + failed + pending + processing + retryPending + cancelled;
    return {
      type,
      total,
      completed,
      failed,
      pending,
      processing,
      retryPending,
      cancelled,
      completionRate: total === 0 ? 0 : roundPercent((completed / total) * 100),
    };
  });
}

function uniqueProductTypes(types: ProductType[]): ProductType[] {
  return PRODUCT_TYPES.filter((type) => types.includes(type));
}

function asBigInt(value: bigint | number | string | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  if (typeof value === 'bigint') return value;
  return BigInt(value);
}

function roundPercent(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundDiv(numerator: bigint, denominator: bigint): bigint {
  const sign = numerator < 0n !== denominator < 0n ? -1n : 1n;
  const absNumerator = numerator < 0n ? -numerator : numerator;
  const absDenominator = denominator < 0n ? -denominator : denominator;
  return sign * ((absNumerator + absDenominator / 2n) / absDenominator);
}

function formatYmdInZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function addCalendarDays(ymd: string, days: number): string {
  const year = Number(ymd.slice(0, 4));
  const month = Number(ymd.slice(5, 7));
  const day = Number(ymd.slice(8, 10));
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function zonedMidnightUtc(ymd: string, timeZone: string): Date {
  const desired = Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)), 0, 0, 0);
  let guess = desired;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = zonedParts(new Date(guess), timeZone);
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    guess += desired - asUtc;
  }
  return new Date(guess);
}

function zonedParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  };
}

function parseCachedOverview(raw: string): DashboardOverviewResponseDto {
  const parsed: unknown = JSON.parse(raw);
  if (!isDashboardOverview(parsed)) {
    throw new Error('Cached dashboard payload is invalid');
  }
  return parsed;
}

function isDashboardOverview(value: unknown): value is DashboardOverviewResponseDto {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return (
    'generatedAt' in value &&
    typeof value.generatedAt === 'string' &&
    'period' in value &&
    typeof value.period === 'object' &&
    value.period !== null &&
    'summary' in value &&
    typeof value.summary === 'object' &&
    value.summary !== null &&
    'orderTrend' in value &&
    Array.isArray(value.orderTrend) &&
    'itemTypeDistribution' in value &&
    typeof value.itemTypeDistribution === 'object' &&
    value.itemTypeDistribution !== null &&
    'fulfillmentStats' in value &&
    Array.isArray(value.fulfillmentStats) &&
    'recentOrders' in value &&
    Array.isArray(value.recentOrders)
  );
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Redis operation timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function jitterWaitMs(): number {
  return LOCK_WAIT_MIN_MS + Math.floor(Math.random() * (LOCK_WAIT_MAX_MS - LOCK_WAIT_MIN_MS + 1));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
