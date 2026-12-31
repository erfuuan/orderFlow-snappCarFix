import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { argon2id, hash } from 'argon2';
import { PrismaClient, ProductStatus, ProductType } from './generated/client.js';

const envFile = resolve(import.meta.dirname, '../../../.env');
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const {
  POSTGRES_HOST = 'localhost',
  POSTGRES_PORT = '5432',
  POSTGRES_USER = '',
  POSTGRES_PASSWORD = '',
  POSTGRES_DB = '',
} = process.env;

if (!POSTGRES_USER || !POSTGRES_DB) {
  throw new Error('POSTGRES_USER and POSTGRES_DB are required to seed the database');
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    host: POSTGRES_HOST,
    port: Number(POSTGRES_PORT),
    user: POSTGRES_USER,
    password: POSTGRES_PASSWORD,
    database: POSTGRES_DB,
  }),
});

const customers = [
  { id: '11111111-1111-4111-8111-000000000001', firstName: 'سارا', lastName: 'محمدی', phone: '09121000001' },
  { id: '11111111-1111-4111-8111-000000000002', firstName: 'امیر', lastName: 'حسینی', phone: '09121000002' },
  { id: '11111111-1111-4111-8111-000000000003', firstName: 'نیلوفر', lastName: 'احمدی', phone: '09121000003' },
  { id: '11111111-1111-4111-8111-000000000004', firstName: 'رضا', lastName: 'کریمی', phone: '09121000004' },
  { id: '11111111-1111-4111-8111-000000000005', firstName: 'مریم', lastName: 'رضایی', phone: '09121000005' },
  { id: '11111111-1111-4111-8111-000000000006', firstName: 'حسین', lastName: 'مرادی', phone: '09121000006' },
  { id: '11111111-1111-4111-8111-000000000007', firstName: 'زهرا', lastName: 'نوری', phone: '09121000007' },
  { id: '11111111-1111-4111-8111-000000000008', firstName: 'علی', lastName: 'جعفری', phone: '09121000008' },
  { id: '11111111-1111-4111-8111-000000000009', firstName: 'فاطمه', lastName: 'کاظمی', phone: '09121000009' },
  { id: '11111111-1111-4111-8111-000000000010', firstName: 'محمد', lastName: 'صادقی', phone: '09121000010' },
];

const products = [
  {
    id: '22222222-2222-4222-8222-000000000001',
    name: 'گزارش کارشناسی دیجیتال خودرو',
    description: 'گزارش دیجیتال کارشناسی بدنه و فنی خودرو',
    type: ProductType.DIGITAL,
    price: 450000n,
    metadata: { format: 'pdf', category: 'inspection' },
  },
  {
    id: '22222222-2222-4222-8222-000000000002',
    name: 'راهنمای نگهداری خودرو',
    description: 'راهنمای دیجیتال سرویس‌های دوره‌ای خودرو',
    type: ProductType.DIGITAL,
    price: 180000n,
    metadata: { format: 'pdf', category: 'guide' },
  },
  {
    id: '22222222-2222-4222-8222-000000000003',
    name: 'گزارش بررسی سلامت خودرو',
    description: 'گزارش دیجیتال سلامت موتور، گیربکس و سیستم برق',
    type: ProductType.DIGITAL,
    price: 390000n,
    metadata: { format: 'pdf', category: 'health' },
  },
  {
    id: '22222222-2222-4222-8222-000000000004',
    name: 'اشتراک یک‌ماهه خدمات خودرو',
    description: 'اشتراک ۳۰ روزه خدمات اسنپ کارفیکس',
    type: ProductType.SUBSCRIPTION,
    price: 980000n,
    subscriptionDurationDays: 30,
  },
  {
    id: '22222222-2222-4222-8222-000000000005',
    name: 'اشتراک سه‌ماهه خدمات خودرو',
    description: 'اشتراک ۹۰ روزه خدمات اسنپ کارفیکس',
    type: ProductType.SUBSCRIPTION,
    price: 2490000n,
    subscriptionDurationDays: 90,
  },
  {
    id: '22222222-2222-4222-8222-000000000006',
    name: 'اشتراک یک‌ساله خدمات خودرو',
    description: 'اشتراک ۳۶۵ روزه خدمات اسنپ کارفیکس',
    type: ProductType.SUBSCRIPTION,
    price: 7990000n,
    subscriptionDurationDays: 365,
  },
  {
    id: '22222222-2222-4222-8222-000000000007',
    name: 'فیلتر روغن',
    description: 'فیلتر روغن مناسب خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: 320000n,
    inventoryId: '33333333-3333-4333-8333-000000000001',
    initialQuantity: 25,
  },
  {
    id: '22222222-2222-4222-8222-000000000008',
    name: 'روغن موتور',
    description: 'روغن موتور ۴ لیتری با گرانروی استاندارد',
    type: ProductType.PHYSICAL,
    price: 890000n,
    inventoryId: '33333333-3333-4333-8333-000000000002',
    initialQuantity: 4,
  },
  {
    id: '22222222-2222-4222-8222-000000000009',
    name: 'لنت ترمز',
    description: 'لنت ترمز جلو مناسب خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: 1850000n,
    inventoryId: '33333333-3333-4333-8333-000000000003',
    initialQuantity: 1,
  },
  {
    id: '22222222-2222-4222-8222-00000000000a',
    name: 'فیلتر هوا',
    description: 'فیلتر هوای موتور',
    type: ProductType.PHYSICAL,
    price: 270000n,
    inventoryId: '33333333-3333-4333-8333-000000000004',
    initialQuantity: 0,
  },
];

async function seed(): Promise<void> {
  for (const customer of customers) {
    await prisma.customer.upsert({
      where: { id: customer.id },
      create: customer,
      update: {},
    });
  }

  for (const product of products) {
    await prisma.product.upsert({
      where: { id: product.id },
      create: {
        id: product.id,
        name: product.name,
        description: product.description,
        type: product.type,
        price: product.price,
        subscriptionDurationDays: product.subscriptionDurationDays ?? null,
        metadata: product.metadata ?? undefined,
        status: ProductStatus.ACTIVE,
      },
      update: {},
    });

    if (product.type === ProductType.PHYSICAL && product.inventoryId && product.initialQuantity !== undefined) {
      const existing = await prisma.inventory.findUnique({ where: { productId: product.id } });
      if (!existing) {
        await prisma.inventory.create({
          data: {
            id: product.inventoryId,
            productId: product.id,
            availableQuantity: product.initialQuantity,
            reservedQuantity: 0,
          },
        });
      }
    }
  }

  const demoPhone = process.env.DEMO_CUSTOMER_PHONE?.trim();
  const demoPassword = process.env.DEMO_CUSTOMER_PASSWORD;
  if (demoPhone && demoPassword) {
    const existing = await prisma.customer.findUnique({
      where: { phone: demoPhone },
      select: { id: true },
    });
    if (!existing) {
      await prisma.customer.create({
        data: {
          firstName: 'مشتری',
          lastName: 'نمایشی',
          phone: demoPhone,
          passwordHash: await hash(demoPassword, { type: argon2id }),
        },
      });
    }
  }
}

try {
  await seed();
  const [customerCount, productCount, inventoryCount] = await Promise.all([
    prisma.customer.count(),
    prisma.product.count(),
    prisma.inventory.count(),
  ]);
  console.log(`Seed completed customers=${customerCount} products=${productCount} inventories=${inventoryCount}`);
} finally {
  await prisma.$disconnect();
}
