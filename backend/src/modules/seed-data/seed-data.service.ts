import { randomInt, randomUUID } from 'node:crypto';
import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { OrderStatus, ProductType } from '../../database/generated/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { ProductsService } from '../products/products.service.js';
import type { CreateSeedDataDto } from './dto/create-seed-data.dto.js';
import type { SeedDataCountsDto, SeedDataResponseDto } from './dto/seed-data-response.dto.js';
import { SEED_DATA_CUSTOMER_NAMES, SEED_DATA_PRODUCTS, type SeedDataProductTemplate } from './seed-data.catalog.js';
import {
  SEED_DATA_CUSTOMER_CONCURRENCY,
  SEED_DATA_DEFAULT_CUSTOMERS,
  SEED_DATA_DEFAULT_ORDERS,
  SEED_DATA_DEFAULT_PRODUCTS,
  SEED_DATA_ORDER_CONCURRENCY,
  SEED_DATA_PHONE_ATTEMPTS,
  SEED_DATA_PHYSICAL_INVENTORY,
  SEED_DATA_PRODUCT_CONCURRENCY,
  SEED_DATA_WORKFLOW_POLL_MS,
  SEED_DATA_WORKFLOW_WAIT_MS,
} from './seed-data.constants.js';

const TERMINAL_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.COMPLETED,
  OrderStatus.FAILED,
  OrderStatus.PARTIALLY_FAILED,
  OrderStatus.CANCELLED,
];

type SeededCustomer = { id: string };
type SeededProduct = { id: string; type: ProductType };

@Injectable()
export class SeedDataService {
  private readonly logger = new Logger(SeedDataService.name);
  private running = false;
  private current: Record<string, unknown> = { running: false, lastResult: null };

  status() { return this.current; }

  start(dto: CreateSeedDataDto = {}) {
    if (this.running) throw new ConflictException('Seed data generation is already running');
    this.current = { ...this.current, running: true, startedAt: new Date().toISOString(), progress: { customers: 0, products: 0, orders: 0 } };
    void this.generate(dto).then((result) => {
      const completedAt = new Date().toISOString();
      this.current = { ...this.current, running: false, completedAt, durationMs: Date.parse(completedAt) - Date.parse(String(this.current.startedAt)), lastResult: result };
    }).catch((error) => {
      const completedAt = new Date().toISOString();
      this.current = { ...this.current, running: false, completedAt, durationMs: Date.parse(completedAt) - Date.parse(String(this.current.startedAt)), lastResult: { failure: error instanceof Error ? error.message : 'Generation failed' } };
      this.logger.error(`Seed data generation failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    return { status: 'started', startedAt: this.current.startedAt };
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly customers: CustomersService,
    private readonly products: ProductsService,
    private readonly orders: OrdersService,
  ) {}

  async generate(dto: CreateSeedDataDto = {}): Promise<SeedDataResponseDto> {
    if (this.running) {
      throw new ConflictException('Seed data generation is already running');
    }
    this.running = true;
    const started = Date.now();
    const requested = {
      customers: dto.customerCount ?? dto.customers ?? SEED_DATA_DEFAULT_CUSTOMERS,
      products: dto.productCount ?? dto.products ?? SEED_DATA_DEFAULT_PRODUCTS,
      orders: dto.orderCount ?? dto.orders ?? SEED_DATA_DEFAULT_ORDERS,
    };

    try {
      if (dto.clearExistingData) await this.clearExistingData();
      const before = await this.countTables();
      const customers = await this.createCustomers(requested.customers);
      this.updateProgress({ customers: requested.customers });
      const products = await this.createProducts(requested.products);
      this.updateProgress({ products: requested.products });
      const orderIds = await this.createOrders(requested.orders, customers, products);
      this.updateProgress({ orders: requested.orders });
      await this.waitForWorkflows(orderIds);
      const totals = await this.countTables();
      const created = this.diffCounts(before, totals);
      this.logger.log(
        `Seed data generated customers=${created.customers} products=${created.products} orders=${created.orders} durationMs=${Date.now() - started}`,
      );
      return { requested, created, totals };
    } finally {
      this.running = false;
    }
  }

  private updateProgress(progress: Record<string, number>) {
    const existing = this.current.progress;
    const previous: Record<string, number> = existing !== null && typeof existing === 'object'
      ? Object.fromEntries(Object.entries(existing).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
      : {};
    this.current = { ...this.current, progress: { ...previous, ...progress } };
  }

  private async clearExistingData(): Promise<void> {
    // The endpoint only permits this from loopback with explicit confirmation. The
    // transaction removes dependents first, preserving schema and infrastructure.
    await this.prisma.$transaction(async (tx) => {
      await tx.processedMessage.deleteMany();
      await tx.outboxEvent.deleteMany();
      await tx.subscriptionActivation.deleteMany();
      await tx.subscription.deleteMany();
      await tx.digitalEntitlement.deleteMany();
      await tx.inventoryReservation.deleteMany();
      await tx.inventory.deleteMany();
      await tx.shipment.deleteMany();
      await tx.payment.deleteMany();
      await tx.orderEvent.deleteMany();
      await tx.orderItem.deleteMany();
      await tx.order.deleteMany();
      await tx.product.deleteMany();
      await tx.customer.deleteMany();
    });
  }

  private async createCustomers(count: number): Promise<SeededCustomer[]> {
    return mapLimit(Array.from({ length: count }, (_, index) => index), SEED_DATA_CUSTOMER_CONCURRENCY, async (index) => {
      const name = SEED_DATA_CUSTOMER_NAMES[index % SEED_DATA_CUSTOMER_NAMES.length];
      if (!name) throw new Error('Seed customer catalog is empty');
      for (let attempt = 0; attempt < SEED_DATA_PHONE_ATTEMPTS; attempt += 1) {
        try {
          const customer = await this.customers.create({
            firstName: name.firstName,
            lastName: name.lastName,
            phone: uniqueSeedPhone(),
          });
          return { id: customer.id };
        } catch (error) {
          if (!(error instanceof ConflictException) || attempt === SEED_DATA_PHONE_ATTEMPTS - 1) throw error;
        }
      }
      throw new Error('Unable to allocate a unique seed customer phone');
    });
  }

  private async createProducts(count: number): Promise<SeededProduct[]> {
    const templates = catalogForCount(count);
    return mapLimit(templates, SEED_DATA_PRODUCT_CONCURRENCY, async (template) => {
      const product = await this.products.create({
        name: template.name,
        description: template.description,
        type: template.type,
        price: template.price,
        subscriptionDurationDays: template.subscriptionDurationDays,
        metadata: template.metadata,
        initialInventoryQuantity: template.type === ProductType.PHYSICAL ? SEED_DATA_PHYSICAL_INVENTORY : undefined,
      });
      return { id: product.id, type: product.type };
    });
  }

  private async createOrders(
    count: number,
    customers: SeededCustomer[],
    products: SeededProduct[],
  ): Promise<string[]> {
    const digital = products.filter((product) => product.type === ProductType.DIGITAL);
    const subscription = products.filter((product) => product.type === ProductType.SUBSCRIPTION);
    const physical = products.filter((product) => product.type === ProductType.PHYSICAL);
    const runId = randomUUID();

    return mapLimit(Array.from({ length: count }, (_, index) => index), SEED_DATA_ORDER_CONCURRENCY, async (index) => {
      const customer = customers[index % customers.length];
      if (!customer) throw new Error('Seed customers are required before creating orders');
      const items = orderItemsFor(index, digital, subscription, physical, products);
      const result = await this.orders.create({ customerId: customer.id, items }, `seed-data-${runId}-${index}`);
      return result.order.id;
    });
  }

  private async waitForWorkflows(orderIds: string[]): Promise<void> {
    if (orderIds.length === 0) return;
    const deadline = Date.now() + SEED_DATA_WORKFLOW_WAIT_MS;
    while (Date.now() < deadline) {
      const open = await this.prisma.order.count({
        where: { id: { in: orderIds }, status: { notIn: TERMINAL_ORDER_STATUSES } },
      });
      if (open === 0) return;
      await sleep(SEED_DATA_WORKFLOW_POLL_MS);
    }
    this.logger.warn(`Seed data workflow wait ended with unfinished orders count=${orderIds.length}`);
  }

  private async countTables(): Promise<SeedDataCountsDto> {
    const [
      customers,
      products,
      orders,
      payments,
      orderItems,
      shipments,
      orderEvents,
      processedMessages,
      inventories,
      inventoryReservations,
      digitalEntitlements,
      subscriptions,
      subscriptionActivations,
      outboxEvents,
    ] = await Promise.all([
      this.prisma.customer.count(),
      this.prisma.product.count(),
      this.prisma.order.count(),
      this.prisma.payment.count(),
      this.prisma.orderItem.count(),
      this.prisma.shipment.count(),
      this.prisma.orderEvent.count(),
      this.prisma.processedMessage.count(),
      this.prisma.inventory.count(),
      this.prisma.inventoryReservation.count(),
      this.prisma.digitalEntitlement.count(),
      this.prisma.subscription.count(),
      this.prisma.subscriptionActivation.count(),
      this.prisma.outboxEvent.count(),
    ]);
    return {
      customers,
      products,
      orders,
      payments,
      orderItems,
      shipments,
      orderEvents,
      processedMessages,
      inventories,
      inventoryReservations,
      digitalEntitlements,
      subscriptions,
      subscriptionActivations,
      outboxEvents,
    };
  }

  private diffCounts(before: SeedDataCountsDto, after: SeedDataCountsDto): SeedDataCountsDto {
    return {
      customers: after.customers - before.customers,
      products: after.products - before.products,
      orders: after.orders - before.orders,
      payments: after.payments - before.payments,
      orderItems: after.orderItems - before.orderItems,
      shipments: after.shipments - before.shipments,
      orderEvents: after.orderEvents - before.orderEvents,
      processedMessages: after.processedMessages - before.processedMessages,
      inventories: after.inventories - before.inventories,
      inventoryReservations: after.inventoryReservations - before.inventoryReservations,
      digitalEntitlements: after.digitalEntitlements - before.digitalEntitlements,
      subscriptions: after.subscriptions - before.subscriptions,
      subscriptionActivations: after.subscriptionActivations - before.subscriptionActivations,
      outboxEvents: after.outboxEvents - before.outboxEvents,
    };
  }
}

function catalogForCount(count: number): SeedDataProductTemplate[] {
  const required = [ProductType.DIGITAL, ProductType.SUBSCRIPTION, ProductType.PHYSICAL].map((type) => {
    const product = SEED_DATA_PRODUCTS.find((entry) => entry.type === type);
    if (!product) throw new Error(`Seed product catalog is missing ${type}`);
    return product;
  });
  const templates = [...required];
  let index = 0;
  while (templates.length < count) {
    const product = SEED_DATA_PRODUCTS[index % SEED_DATA_PRODUCTS.length];
    if (!product) throw new Error('Seed product catalog is empty');
    templates.push(product);
    index += 1;
  }
  return templates.slice(0, count);
}

function orderItemsFor(
  index: number,
  digital: SeededProduct[],
  subscription: SeededProduct[],
  physical: SeededProduct[],
  products: SeededProduct[],
): { productId: string; quantity: number }[] {
  const pick = (list: SeededProduct[], fallback: SeededProduct[]) => {
    const source = list.length > 0 ? list : fallback;
    const product = source[index % source.length];
    if (!product) throw new Error('Seed products are required before creating orders');
    return product;
  };

  const mixedDigital = digital[index % Math.max(digital.length, 1)];
  const mixedSubscription = subscription[index % Math.max(subscription.length, 1)];
  const mixedPhysical = physical[index % Math.max(physical.length, 1)];
  if (index % 4 === 0 && mixedDigital && mixedSubscription && mixedPhysical) {
    return [
      { productId: mixedDigital.id, quantity: 1 },
      { productId: mixedSubscription.id, quantity: 1 },
      { productId: mixedPhysical.id, quantity: 1 },
    ];
  }
  if (index % 4 === 1) return [{ productId: pick(digital, products).id, quantity: 1 }];
  if (index % 4 === 2) return [{ productId: pick(subscription, products).id, quantity: 1 }];
  return [{ productId: pick(physical, products).id, quantity: 1 }];
}

function uniqueSeedPhone(): string {
  return `09${String(randomInt(10_000_000, 99_999_999)).padStart(9, '0')}`;
}

async function mapLimit<T, R>(items: T[], limit: number, mapper: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item === undefined) throw new Error('Seed generation item is missing');
      results[index] = await mapper(item, index);
    }
  });
  await Promise.all(workers);
  return results;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
