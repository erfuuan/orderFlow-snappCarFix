import { ConflictException } from '@nestjs/common';
import type { PrismaService } from '../../database/prisma.service.js';
import type { CustomersService } from '../customers/customers.service.js';
import type { OrdersService } from '../orders/orders.service.js';
import type { ProductsService } from '../products/products.service.js';
import { SeedDataService } from './seed-data.service.js';
import {
  SEED_DATA_DEFAULT_CUSTOMERS,
  SEED_DATA_DEFAULT_ORDERS,
  SEED_DATA_DEFAULT_PRODUCTS,
} from './seed-data.constants.js';

function emptyCounts() {
  return {
    customer: { count: vi.fn().mockResolvedValue(0) },
    product: { count: vi.fn().mockResolvedValue(0) },
    order: { count: vi.fn().mockResolvedValue(0) },
    payment: { count: vi.fn().mockResolvedValue(0) },
    orderItem: { count: vi.fn().mockResolvedValue(0) },
    shipment: { count: vi.fn().mockResolvedValue(0) },
    orderEvent: { count: vi.fn().mockResolvedValue(0) },
    processedMessage: { count: vi.fn().mockResolvedValue(0) },
    inventory: { count: vi.fn().mockResolvedValue(0) },
    inventoryReservation: { count: vi.fn().mockResolvedValue(0) },
    digitalEntitlement: { count: vi.fn().mockResolvedValue(0) },
    subscription: { count: vi.fn().mockResolvedValue(0) },
    subscriptionActivation: { count: vi.fn().mockResolvedValue(0) },
    outboxEvent: { count: vi.fn().mockResolvedValue(0) },
  };
}

describe('SeedDataService', () => {
  const prisma = emptyCounts();
  const customers = { create: vi.fn() };
  const products = { create: vi.fn() };
  const orders = { create: vi.fn() };
  const service = new SeedDataService(
    prisma as unknown as PrismaService,
    customers as unknown as CustomersService,
    products as unknown as ProductsService,
    orders as unknown as OrdersService,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(prisma, emptyCounts());
    customers.create.mockImplementation(async (dto: { firstName: string }) => ({ id: dto.firstName }));
    products.create.mockImplementation(async (dto: { type: string; name: string }) => ({
      id: `${dto.type}-${dto.name}`,
      type: dto.type,
    }));
    orders.create.mockImplementation(async (_dto: unknown, key: string) => ({
      created: true,
      order: { id: key },
    }));
  });

  it('uses the default dataset sizes and existing create workflows', async () => {
    const result = await service.generate();
    expect(result.requested).toEqual({
      customers: SEED_DATA_DEFAULT_CUSTOMERS,
      products: SEED_DATA_DEFAULT_PRODUCTS,
      orders: SEED_DATA_DEFAULT_ORDERS,
    });
    expect(customers.create).toHaveBeenCalledTimes(SEED_DATA_DEFAULT_CUSTOMERS);
    expect(products.create).toHaveBeenCalledTimes(SEED_DATA_DEFAULT_PRODUCTS);
    expect(orders.create).toHaveBeenCalledTimes(SEED_DATA_DEFAULT_ORDERS);
    expect(customers.create.mock.calls[0]?.[0]).toMatchObject({ firstName: 'سارا', lastName: 'محمدی' });
    expect(products.create.mock.calls.some((call) => call[0].type === 'DIGITAL')).toBe(true);
    expect(products.create.mock.calls.some((call) => call[0].type === 'SUBSCRIPTION')).toBe(true);
    expect(products.create.mock.calls.some((call) => call[0].type === 'PHYSICAL')).toBe(true);
  });

  it('rejects concurrent generation', async () => {
    let release: (() => void) | undefined;
    customers.create.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ id: 'customer-1' });
        }),
    );

    const first = service.generate({ customers: 1, products: 3, orders: 1 });
    await vi.waitFor(() => expect(customers.create).toHaveBeenCalled());
    await expect(service.generate({ customers: 1, products: 3, orders: 1 })).rejects.toBeInstanceOf(ConflictException);
    release?.();
    await first;
  });
});
