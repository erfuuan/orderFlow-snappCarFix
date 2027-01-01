import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { argon2id, hash } from 'argon2';
import {
  EntitlementStatus,
  OrderEventType,
  OrderItemStatus,
  OrderStatus,
  PaymentStatus,
  Prisma,
  PrismaClient,
  ProductStatus,
  ProductType,
  ReservationStatus,
  ShipmentStatus,
  SubscriptionStatus,
} from './generated/client.js';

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

const TIMEZONE = 'Asia/Tehran';
const PREFIX = {
  customer: '11111111-1111-4111-8111',
  product: '22222222-2222-4222-8222',
  inventory: '33333333-3333-4333-8333',
  order: '44444444-4444-4444-8444',
  payment: '55555555-5555-4555-8555',
  item: '66666666-6666-4666-8666',
  shipment: '77777777-7777-4777-8777',
  event: '88888888-8888-4888-8888',
  reservation: '99999999-9999-4999-8999',
  entitlement: 'aaaaaaaa-aaaa-4aaa-8aaa',
  subscription: 'bbbbbbbb-bbbb-4bbb-8bbb',
  activation: 'cccccccc-cccc-4ccc-8ccc',
} as const;

const FIRST_NAMES = [
  'سارا', 'امیر', 'نیلوفر', 'رضا', 'مریم', 'حسین', 'زهرا', 'علی', 'فاطمه', 'محمد',
  'نگار', 'کیانوش', 'الهام', 'پویا', 'شیرین', 'مهدی', 'پرستو', 'فرزان', 'آزاده', 'کامران',
  'لیلا', 'بهرام', 'سپیده', 'جواد', 'ترانه',
];
const LAST_NAMES = [
  'محمدی', 'حسینی', 'احمدی', 'کریمی', 'رضایی', 'مرادی', 'نوری', 'جعفری', 'کاظمی', 'صادقی',
  'موسوی', 'فرهادی', 'شریفی', 'اکبری', 'یوسفی', 'رحیمی', 'قاسمی', 'جلالی', 'محمودی', 'سلطانی',
  'منصوری', 'عباسی', 'باقری', 'خسروی', 'اسدی',
];

const ORIGINAL_CUSTOMERS = [
  { firstName: 'سارا', lastName: 'محمدی', phone: '09121000001' },
  { firstName: 'امیر', lastName: 'حسینی', phone: '09121000002' },
  { firstName: 'نیلوفر', lastName: 'احمدی', phone: '09121000003' },
  { firstName: 'رضا', lastName: 'کریمی', phone: '09121000004' },
  { firstName: 'مریم', lastName: 'رضایی', phone: '09121000005' },
  { firstName: 'حسین', lastName: 'مرادی', phone: '09121000006' },
  { firstName: 'زهرا', lastName: 'نوری', phone: '09121000007' },
  { firstName: 'علی', lastName: 'جعفری', phone: '09121000008' },
  { firstName: 'فاطمه', lastName: 'کاظمی', phone: '09121000009' },
  { firstName: 'محمد', lastName: 'صادقی', phone: '09121000010' },
];

type ProductTemplate = {
  name: string;
  description: string;
  type: ProductType;
  price: bigint;
  subscriptionDurationDays?: number;
  metadata?: Record<string, string>;
  initialQuantity?: number;
};

// 13 COMPLETED, 2 FAILED, 3 PARTIALLY_FAILED, 2 PENDING in every 20 orders.
const ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.COMPLETED, OrderStatus.COMPLETED, OrderStatus.FAILED, OrderStatus.COMPLETED,
  OrderStatus.PARTIALLY_FAILED, OrderStatus.COMPLETED, OrderStatus.PENDING, OrderStatus.COMPLETED,
  OrderStatus.COMPLETED, OrderStatus.PARTIALLY_FAILED, OrderStatus.COMPLETED, OrderStatus.COMPLETED,
  OrderStatus.FAILED, OrderStatus.COMPLETED, OrderStatus.PARTIALLY_FAILED, OrderStatus.COMPLETED,
  OrderStatus.PENDING, OrderStatus.COMPLETED, OrderStatus.COMPLETED, OrderStatus.COMPLETED,
];

const PRODUCTS: ProductTemplate[] = [
  {
    name: 'گزارش کارشناسی دیجیتال خودرو',
    description: 'گزارش دیجیتال کارشناسی بدنه و فنی خودرو',
    type: ProductType.DIGITAL,
    price: 450000n,
    metadata: { format: 'pdf', category: 'inspection' },
  },
  {
    name: 'راهنمای نگهداری خودرو',
    description: 'راهنمای دیجیتال سرویس‌های دوره‌ای خودرو',
    type: ProductType.DIGITAL,
    price: 180000n,
    metadata: { format: 'pdf', category: 'guide' },
  },
  {
    name: 'گزارش بررسی سلامت خودرو',
    description: 'گزارش دیجیتال سلامت موتور، گیربکس و سیستم برق',
    type: ProductType.DIGITAL,
    price: 390000n,
    metadata: { format: 'pdf', category: 'health' },
  },
  {
    name: 'اشتراک یک‌ماهه خدمات خودرو',
    description: 'اشتراک ۳۰ روزه خدمات اسنپ کارفیکس',
    type: ProductType.SUBSCRIPTION,
    price: 980000n,
    subscriptionDurationDays: 30,
  },
  {
    name: 'اشتراک سه‌ماهه خدمات خودرو',
    description: 'اشتراک ۹۰ روزه خدمات اسنپ کارفیکس',
    type: ProductType.SUBSCRIPTION,
    price: 2490000n,
    subscriptionDurationDays: 90,
  },
  {
    name: 'اشتراک یک‌ساله خدمات خودرو',
    description: 'اشتراک ۳۶۵ روزه خدمات اسنپ کارفیکس',
    type: ProductType.SUBSCRIPTION,
    price: 7990000n,
    subscriptionDurationDays: 365,
  },
  {
    name: 'فیلتر روغن',
    description: 'فیلتر روغن مناسب خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: 320000n,
    initialQuantity: 180,
  },
  {
    name: 'روغن موتور',
    description: 'روغن موتور ۴ لیتری با گرانروی استاندارد',
    type: ProductType.PHYSICAL,
    price: 890000n,
    initialQuantity: 140,
  },
  {
    name: 'لنت ترمز',
    description: 'لنت ترمز جلو مناسب خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: 1850000n,
    initialQuantity: 120,
  },
  {
    name: 'فیلتر هوا',
    description: 'فیلتر هوای موتور',
    type: ProductType.PHYSICAL,
    price: 270000n,
    initialQuantity: 160,
  },
  {
    name: 'گزارش کد VIN خودرو',
    description: 'استعلام تاریخچه و اصالت خودرو بر اساس کد VIN',
    type: ProductType.DIGITAL,
    price: 290000n,
    metadata: { format: 'pdf', category: 'vin' },
  },
  {
    name: 'چک‌لیست بازدید پیش از خرید',
    description: 'فهرست بررسی‌های فنی و بدنه پیش از خرید خودروی دست‌دوم',
    type: ProductType.DIGITAL,
    price: 150000n,
    metadata: { format: 'pdf', category: 'checklist' },
  },
  {
    name: 'گزارش زمان‌بندی سرویس دوره‌ای',
    description: 'برنامه دیجیتال سرویس‌های دوره‌ای بر اساس کارکرد خودرو',
    type: ProductType.DIGITAL,
    price: 220000n,
    metadata: { format: 'pdf', category: 'service' },
  },
  {
    name: 'دفترچه دیجیتال تعمیرات خودرو',
    description: 'مستندات تعمیر و نگهداری مدل‌های مختلف خودرو',
    type: ProductType.DIGITAL,
    price: 340000n,
    metadata: { format: 'pdf', category: 'manual' },
  },
  {
    name: 'نقشه سیستم برق خودرو',
    description: 'نقشه دیجیتال مدارهای برقی و فیوزهای خودرو',
    type: ProductType.DIGITAL,
    price: 420000n,
    metadata: { format: 'pdf', category: 'wiring' },
  },
  {
    name: 'گزارش برآورد هزینه تعمیر',
    description: 'برآورد هزینه قطعات و دستمزد تعمیرات متداول',
    type: ProductType.DIGITAL,
    price: 260000n,
    metadata: { format: 'pdf', category: 'estimate' },
  },
  {
    name: 'آرشیو اسناد و فاکتورهای خودرو',
    description: 'بایگانی دیجیتال فاکتورها و سوابق مالکیت خودرو',
    type: ProductType.DIGITAL,
    price: 190000n,
    metadata: { format: 'pdf', category: 'records' },
  },
  {
    name: 'اشتراک شش‌ماهه خدمات خودرو',
    description: 'اشتراک ۱۸۰ روزه خدمات اسنپ کارفیکس',
    type: ProductType.SUBSCRIPTION,
    price: 4590000n,
    subscriptionDurationDays: 180,
  },
  {
    name: 'اشتراک امداد جاده‌ای یک‌ماهه',
    description: '۳۰ روز پوشش امداد و کمک‌رسانی در جاده',
    type: ProductType.SUBSCRIPTION,
    price: 690000n,
    subscriptionDurationDays: 30,
  },
  {
    name: 'اشتراک امداد جاده‌ای سه‌ماهه',
    description: '۹۰ روز پوشش امداد و کمک‌رسانی در جاده',
    type: ProductType.SUBSCRIPTION,
    price: 1750000n,
    subscriptionDurationDays: 90,
  },
  {
    name: 'اشتراک نگهداری ناوگان یک‌ماهه',
    description: 'سرویس و پایش خودروهای ناوگان برای ۳۰ روز',
    type: ProductType.SUBSCRIPTION,
    price: 2990000n,
    subscriptionDurationDays: 30,
  },
  {
    name: 'اشتراک نگهداری ناوگان یک‌ساله',
    description: 'سرویس و پایش خودروهای ناوگان برای ۳۶۵ روز',
    type: ProductType.SUBSCRIPTION,
    price: 11900000n,
    subscriptionDurationDays: 365,
  },
  {
    name: 'اشتراک معاینه فنی سالانه',
    description: 'یادآوری و پیگیری معاینه فنی به مدت یک سال',
    type: ProductType.SUBSCRIPTION,
    price: 1290000n,
    subscriptionDurationDays: 365,
  },
  {
    name: 'اشتراک پشتیبانی فنی خودرو',
    description: 'مشاوره و پشتیبانی فنی ۹۰ روزه',
    type: ProductType.SUBSCRIPTION,
    price: 1590000n,
    subscriptionDurationDays: 90,
  },
  {
    name: 'شمع موتور',
    description: 'شمع موتور مناسب خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: 410000n,
    initialQuantity: 200,
  },
  {
    name: 'تسمه تایم',
    description: 'تسمه تایم مناسب خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: 1250000n,
    initialQuantity: 90,
  },
  {
    name: 'مایع خنک‌کننده رادیاتور',
    description: 'ضدیخ و مایع خنک‌کننده استاندارد موتور',
    type: ProductType.PHYSICAL,
    price: 230000n,
    initialQuantity: 180,
  },
  {
    name: 'باتری خودرو ۶۰ آمپر',
    description: 'باتری سیلد اسیدی ۶۰ آمپرساعت',
    type: ProductType.PHYSICAL,
    price: 3450000n,
    initialQuantity: 60,
  },
  {
    name: 'تیغه برف‌پاک‌کن',
    description: 'جفت تیغه برف‌پاک‌کن جلو',
    type: ProductType.PHYSICAL,
    price: 95000n,
    initialQuantity: 240,
  },
  {
    name: 'لاستیک چرخ ۱۶ اینچ',
    description: 'تایر سواری ۱۶ اینچ با آج استاندارد',
    type: ProductType.PHYSICAL,
    price: 2850000n,
    initialQuantity: 80,
  },
  {
    name: 'کمک‌فنر جلو',
    description: 'کمک‌فنر جلو مناسب خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: 1950000n,
    initialQuantity: 70,
  },
  {
    name: 'دیسک ترمز جلو',
    description: 'دیسک ترمز جلو با کیفیت استاندارد',
    type: ProductType.PHYSICAL,
    price: 1420000n,
    initialQuantity: 110,
  },
  {
    name: 'روغن گیربکس اتوماتیک',
    description: 'روغن مخصوص گیربکس اتوماتیک ۴ لیتری',
    type: ProductType.PHYSICAL,
    price: 1290000n,
    initialQuantity: 100,
  },
  {
    name: 'فیلتر کابین هوا',
    description: 'فیلتر تصفیه هوای کابین خودرو',
    type: ProductType.PHYSICAL,
    price: 185000n,
    initialQuantity: 190,
  },
  {
    name: 'فیلتر سوخت',
    description: 'فیلتر سوخت تعویضی خودروهای انژکتوری',
    type: ProductType.PHYSICAL,
    price: 260000n,
    initialQuantity: 150,
  },
  {
    name: 'رادیاتور موتور',
    description: 'رادیاتور آلومینیومی خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: 2120000n,
    initialQuantity: 65,
  },
  {
    name: 'واشر سرسیلندر',
    description: 'واشر سرسیلندر مقاوم در برابر حرارت',
    type: ProductType.PHYSICAL,
    price: 780000n,
    initialQuantity: 95,
  },
  {
    name: 'دینام خودرو',
    description: 'دینام شارژ ۱۲ ولت مناسب خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: 3750000n,
    initialQuantity: 55,
  },
  {
    name: 'استارت موتور',
    description: 'استارت برقی موتور خودرو',
    type: ProductType.PHYSICAL,
    price: 2950000n,
    initialQuantity: 55,
  },
  {
    name: 'کیت تعمیر ترمز',
    description: 'مجموعه لنت، دیسک و لوازم تعمیر ترمز',
    type: ProductType.PHYSICAL,
    price: 620000n,
    initialQuantity: 130,
  },
];

function id(prefix: string, index: number): string {
  return `${prefix}-${(index + 1).toString(16).padStart(12, '0')}`;
}

function ymdInTehran(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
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

function tehranMidnight(ymd: string): Date {
  const desired = Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)));
  let guess = desired;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: TIMEZONE,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(guess));
    const read = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
    const asUtc = Date.UTC(read('year'), read('month') - 1, read('day'), read('hour'), read('minute'), read('second'));
    guess += desired - asUtc;
  }
  return new Date(guess);
}

function cappedPlus(date: Date, seconds: number, now: Date): Date {
  return new Date(Math.min(date.getTime() + seconds * 1000, now.getTime() - 1000));
}

function hashRequest(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

async function seed(): Promise<void> {
  const now = new Date();
  const todayYmd = ymdInTehran(now);

  const customerRows = Array.from({ length: 100 }, (_, index) => {
    const original = ORIGINAL_CUSTOMERS[index];
    return {
      id: id(PREFIX.customer, index),
      firstName: original?.firstName ?? FIRST_NAMES[index % FIRST_NAMES.length],
      lastName: original?.lastName ?? LAST_NAMES[(index * 3 + 2) % LAST_NAMES.length],
      phone: `09121${String(index + 1).padStart(6, '0')}`,
      createdAt: cappedPlus(tehranMidnight(addCalendarDays(todayYmd, -(120 - index))), 3600 * (8 + (index % 10)), now),
    };
  });
  await prisma.customer.createMany({ data: customerRows, skipDuplicates: true });

  const productRows = PRODUCTS.map((product, index) => ({
    id: id(PREFIX.product, index),
    name: product.name,
    description: product.description,
    type: product.type,
    price: product.price,
    subscriptionDurationDays: product.subscriptionDurationDays ?? null,
    metadata: product.metadata ?? undefined,
    status: ProductStatus.ACTIVE,
    createdAt: cappedPlus(tehranMidnight(addCalendarDays(todayYmd, -100)), 3600 * index, now),
  }));
  await prisma.product.createMany({ data: productRows, skipDuplicates: true });

  const inventoryRows = PRODUCTS.flatMap((product, index) =>
    product.type === ProductType.PHYSICAL && product.initialQuantity !== undefined
      ? [{
          id: id(PREFIX.inventory, index),
          productId: id(PREFIX.product, index),
          availableQuantity: product.initialQuantity,
          reservedQuantity: 0,
        }]
      : [],
  );
  await prisma.inventory.createMany({ data: inventoryRows, skipDuplicates: true });

  const digital = PRODUCTS.flatMap((product, index) =>
    product.type === ProductType.DIGITAL ? [{ ...product, index }] : [],
  );
  const subscription = PRODUCTS.flatMap((product, index) =>
    product.type === ProductType.SUBSCRIPTION ? [{ ...product, index }] : [],
  );
  const physical = PRODUCTS.flatMap((product, index) =>
    product.type === ProductType.PHYSICAL ? [{ ...product, index }] : [],
  );

  const orderRows: Prisma.OrderCreateManyInput[] = [];
  const paymentRows: Prisma.PaymentCreateManyInput[] = [];
  const itemRows: Prisma.OrderItemCreateManyInput[] = [];
  const shipmentRows: Prisma.ShipmentCreateManyInput[] = [];
  const reservationRows: Prisma.InventoryReservationCreateManyInput[] = [];
  const entitlementRows: Prisma.DigitalEntitlementCreateManyInput[] = [];
  const subscriptionRows: Prisma.SubscriptionCreateManyInput[] = [];
  const activationRows: Prisma.SubscriptionActivationCreateManyInput[] = [];
  const eventRows: Prisma.OrderEventCreateManyInput[] = [];
  const usedSubscriptions = new Set<string>();

  let itemSeq = 0;
  let eventSeq = 0;
  let shipmentSeq = 0;
  let reservationSeq = 0;
  let entitlementSeq = 0;
  let subscriptionSeq = 0;
  let activationSeq = 0;

  for (let index = 0; index < 300; index += 1) {
    const daysAgo = index < 120 ? Math.floor(index / 4) : 30 + Math.floor((index - 120) / 3);
    const dayStart = tehranMidnight(addCalendarDays(todayYmd, -daysAgo));
    const createdAt = daysAgo === 0
      ? new Date(dayStart.getTime() + Math.floor((now.getTime() - dayStart.getTime()) * (0.75 - (index % 4) * 0.15)))
      : cappedPlus(dayStart, 3600 * (8 + (index % 12)) + 60 * ((index * 13) % 60), now);

    const orderId = id(PREFIX.order, index);
    const customerId = customerRows[index % customerRows.length].id;
    const idempotencyKey = `seed-order-${orderId}`;

    const status = ORDER_STATUSES[index % ORDER_STATUSES.length];
    const rot = index % 10;
    const pattern = index % 4;
    const pickSubscription = (start: number) => {
      for (let offset = 0; offset < subscription.length; offset += 1) {
        const candidate = subscription[(start + offset) % subscription.length];
        if (!usedSubscriptions.has(`${customerId}|${candidate.index}`)) return candidate;
      }
      return subscription[start % subscription.length];
    };
    const selected = pattern === 0
      ? [digital[rot], pickSubscription(rot), physical[rot]]
      : pattern === 1 ? [digital[(rot + 1) % digital.length], physical[(rot + 2) % physical.length]]
      : pattern === 2 ? [pickSubscription(rot + 2), digital[(rot + 3) % digital.length]]
      : [physical[(rot + 3) % physical.length]];
    if (status === OrderStatus.PARTIALLY_FAILED && selected.length < 2) {
      selected.push(digital[(rot + 4) % digital.length]);
    }
    const failItemAt = status === OrderStatus.PARTIALLY_FAILED ? selected.length - 1 : -1;
    const itemStatus = (at: number) => status === OrderStatus.FAILED ? OrderItemStatus.CANCELLED
      : status === OrderStatus.PENDING ? OrderItemStatus.PENDING
      : at === failItemAt ? OrderItemStatus.FAILED
      : OrderItemStatus.COMPLETED;

    const paymentId = id(PREFIX.payment, index);
    const paymentStatus = status === OrderStatus.PENDING ? PaymentStatus.PENDING
      : status === OrderStatus.FAILED ? PaymentStatus.FAILED
      : PaymentStatus.SUCCEEDED;
    const paymentTime = cappedPlus(createdAt, 12 + (index % 15), now);

    let totalAmount = 0n;
    const preparedItems = selected.map((product, at) => {
      const quantity = product.type === ProductType.PHYSICAL ? 1 : 1 + (index % 2);
      const lineTotal = product.price * BigInt(quantity);
      totalAmount += lineTotal;
      const itemId = id(PREFIX.item, itemSeq++);
      const itemState = itemStatus(at);
      const finishTime = cappedPlus(paymentTime, 10 + at * 4, now);
      return {
        itemId,
        product,
        quantity,
        lineTotal,
        state: itemState,
        finishTime,
        failureReason: itemState === OrderItemStatus.FAILED ? 'Fulfillment provider rejected the request'
          : itemState === OrderItemStatus.CANCELLED ? 'Payment failed before fulfillment' : null,
      };
    });

    const lastTime = preparedItems.reduce((latest, item) => item.finishTime > latest ? item.finishTime : latest, paymentTime);
    const settled = status !== OrderStatus.PENDING;

    orderRows.push({
      id: orderId,
      customerId,
      status,
      totalAmount,
      idempotencyKey,
      requestHash: hashRequest(idempotencyKey),
      failureReason: status === OrderStatus.FAILED ? 'Payment provider declined the transaction'
        : status === OrderStatus.PARTIALLY_FAILED ? 'One or more items failed fulfillment' : null,
      completedAt: settled ? lastTime : null,
      createdAt,
      updatedAt: lastTime,
    });

    paymentRows.push({
      id: paymentId,
      orderId,
      amount: totalAmount,
      status: paymentStatus,
      reference: `seed-payment-${orderId}`,
      attempts: paymentStatus === PaymentStatus.PENDING ? 0 : 1,
      failureReason: paymentStatus === PaymentStatus.FAILED ? 'Payment provider declined the transaction' : null,
      paidAt: paymentStatus === PaymentStatus.SUCCEEDED ? paymentTime : null,
      createdAt,
      updatedAt: paymentTime,
    });

    let eventTime = createdAt;
    const appendEvent = (eventType: OrderEventType, previousStatus: string | null, newStatus: string | null, orderItemId?: string) => {
      eventTime = cappedPlus(eventTime, 1 + (eventSeq % 3), now);
      eventRows.push({
        id: id(PREFIX.event, eventSeq++),
        orderId,
        orderItemId,
        eventType,
        previousStatus,
        newStatus,
        createdAt: eventTime,
      });
    };

    appendEvent(OrderEventType.ORDER_CREATED, null, OrderStatus.PENDING);
    if (status === OrderStatus.PENDING) {
      for (const item of preparedItems) {
        itemRows.push({
          id: item.itemId,
          orderId,
          productId: id(PREFIX.product, item.product.index),
          productType: item.product.type,
          quantity: item.quantity,
          unitPrice: item.product.price,
          totalAmount: item.lineTotal,
          subscriptionDurationDays: item.product.subscriptionDurationDays ?? null,
          status: OrderItemStatus.PENDING,
          attempts: 0,
          maxAttempts: 3,
          createdAt,
          updatedAt: createdAt,
        });
      }
      continue;
    }

    appendEvent(OrderEventType.PAYMENT_STARTED, OrderStatus.PENDING, OrderStatus.PAYMENT_PROCESSING);
    if (paymentStatus === PaymentStatus.FAILED) {
      appendEvent(OrderEventType.PAYMENT_FAILED, OrderStatus.PAYMENT_PROCESSING, OrderStatus.FAILED);
      for (const item of preparedItems) {
        itemRows.push({
          id: item.itemId,
          orderId,
          productId: id(PREFIX.product, item.product.index),
          productType: item.product.type,
          quantity: item.quantity,
          unitPrice: item.product.price,
          totalAmount: item.lineTotal,
          subscriptionDurationDays: item.product.subscriptionDurationDays ?? null,
          status: item.state,
          attempts: 0,
          maxAttempts: 3,
          failureReason: item.failureReason,
          createdAt,
          updatedAt: paymentTime,
        });
      }
      appendEvent(OrderEventType.ORDER_FAILED, OrderStatus.PAYMENT_PROCESSING, OrderStatus.FAILED);
      continue;
    }

    appendEvent(OrderEventType.PAYMENT_SUCCEEDED, OrderStatus.PAYMENT_PROCESSING, OrderStatus.PAID);

    for (const item of preparedItems) {
      itemRows.push({
        id: item.itemId,
        orderId,
        productId: id(PREFIX.product, item.product.index),
        productType: item.product.type,
        quantity: item.quantity,
        unitPrice: item.product.price,
        totalAmount: item.lineTotal,
        subscriptionDurationDays: item.product.subscriptionDurationDays ?? null,
        status: item.state,
        attempts: item.state === OrderItemStatus.PENDING ? 0 : 1,
        maxAttempts: 3,
        completedAt: item.state === OrderItemStatus.COMPLETED ? item.finishTime : null,
        failureReason: item.failureReason,
        createdAt,
        updatedAt: item.finishTime,
      });

      if (item.product.type === ProductType.PHYSICAL) {
        const confirmed = item.state === OrderItemStatus.COMPLETED;
        const shippedAt = cappedPlus(createdAt, 1800, now);
        const deliveredAt = confirmed ? cappedPlus(createdAt, 86400, now) : null;
        shipmentRows.push({
          id: id(PREFIX.shipment, shipmentSeq++),
          orderItemId: item.itemId,
          trackingCode: `SNPC-${orderId.slice(-8)}-${item.itemId.slice(-4)}`,
          status: confirmed ? ShipmentStatus.DELIVERED : ShipmentStatus.FAILED,
          failureReason: confirmed ? null : item.failureReason,
          shippedAt: confirmed ? shippedAt : null,
          deliveredAt,
          createdAt: item.finishTime,
          updatedAt: deliveredAt ?? item.finishTime,
        });

        reservationRows.push({
          id: id(PREFIX.reservation, reservationSeq++),
          inventoryId: id(PREFIX.inventory, item.product.index),
          orderItemId: item.itemId,
          quantity: item.quantity,
          status: confirmed ? ReservationStatus.CONFIRMED : ReservationStatus.RELEASED,
          reservedAt: cappedPlus(createdAt, 6, now),
          confirmedAt: confirmed ? item.finishTime : null,
          releasedAt: confirmed ? null : item.finishTime,
          createdAt: cappedPlus(createdAt, 6, now),
          updatedAt: item.finishTime,
        });
        appendEvent(OrderEventType.INVENTORY_RESERVED, null, ReservationStatus.RESERVED, item.itemId);
        appendEvent(OrderEventType.SHIPMENT_CREATED, null, confirmed ? ShipmentStatus.DELIVERED : ShipmentStatus.FAILED, item.itemId);
      }

      if (item.state === OrderItemStatus.COMPLETED && item.product.type === ProductType.DIGITAL) {
        entitlementRows.push({
          id: id(PREFIX.entitlement, entitlementSeq++),
          customerId,
          productId: id(PREFIX.product, item.product.index),
          orderItemId: item.itemId,
          status: EntitlementStatus.ACTIVE,
          grantedAt: item.finishTime,
          createdAt: item.finishTime,
          updatedAt: item.finishTime,
        });
      }

      if (item.state === OrderItemStatus.COMPLETED && item.product.type === ProductType.SUBSCRIPTION) {
        const key = `${customerId}|${item.product.index}`;
        if (!usedSubscriptions.has(key)) {
          usedSubscriptions.add(key);
          const duration = item.product.subscriptionDurationDays ?? 30;
          const startsAt = item.finishTime;
          const expiresAt = new Date(startsAt.getTime() + duration * 86400 * 1000);
          const subscriptionId = id(PREFIX.subscription, subscriptionSeq++);
          subscriptionRows.push({
            id: subscriptionId,
            customerId,
            productId: id(PREFIX.product, item.product.index),
            status: expiresAt > now ? SubscriptionStatus.ACTIVE : SubscriptionStatus.EXPIRED,
            startsAt,
            expiresAt,
            createdAt: startsAt,
            updatedAt: startsAt,
          });
          activationRows.push({
            id: id(PREFIX.activation, activationSeq++),
            subscriptionId,
            orderItemId: item.itemId,
            durationDays: duration,
            newExpiresAt: expiresAt,
            createdAt: startsAt,
          });
        }
      }

      appendEvent(
        item.state === OrderItemStatus.COMPLETED ? OrderEventType.ITEM_COMPLETED : OrderEventType.ITEM_FAILED,
        OrderItemStatus.PENDING,
        item.state,
        item.itemId,
      );
    }

    appendEvent(
      status === OrderStatus.COMPLETED ? OrderEventType.ORDER_COMPLETED : OrderEventType.ORDER_PARTIALLY_FAILED,
      OrderStatus.PROCESSING,
      status,
    );
  }

  await prisma.order.createMany({ data: orderRows, skipDuplicates: true });
  await prisma.payment.createMany({ data: paymentRows, skipDuplicates: true });
  await prisma.orderItem.createMany({ data: itemRows, skipDuplicates: true });
  await prisma.shipment.createMany({ data: shipmentRows, skipDuplicates: true });
  await prisma.inventoryReservation.createMany({ data: reservationRows, skipDuplicates: true });
  await prisma.digitalEntitlement.createMany({ data: entitlementRows, skipDuplicates: true });
  await prisma.subscription.createMany({ data: subscriptionRows, skipDuplicates: true });
  await prisma.subscriptionActivation.createMany({ data: activationRows, skipDuplicates: true });
  await prisma.orderEvent.createMany({ data: eventRows, skipDuplicates: true });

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
  const [customerCount, productCount, inventoryCount, orderCount] = await Promise.all([
    prisma.customer.count(),
    prisma.product.count(),
    prisma.inventory.count(),
    prisma.order.count(),
  ]);
  console.log(`Seed completed customers=${customerCount} products=${productCount} inventories=${inventoryCount} orders=${orderCount}`);
} finally {
  await prisma.$disconnect();
}
