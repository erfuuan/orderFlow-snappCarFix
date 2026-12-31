import { ProductType } from '../../database/generated/client.js';

export const SEED_DATA_CUSTOMER_NAMES = [
  { firstName: 'سارا', lastName: 'محمدی' },
  { firstName: 'امیر', lastName: 'حسینی' },
  { firstName: 'نیلوفر', lastName: 'احمدی' },
  { firstName: 'رضا', lastName: 'کریمی' },
  { firstName: 'مریم', lastName: 'رضایی' },
  { firstName: 'حسین', lastName: 'مرادی' },
  { firstName: 'زهرا', lastName: 'نوری' },
  { firstName: 'علی', lastName: 'جعفری' },
  { firstName: 'فاطمه', lastName: 'کاظمی' },
  { firstName: 'محمد', lastName: 'صادقی' },
  { firstName: 'نگار', lastName: 'موسوی' },
  { firstName: 'کیانوش', lastName: 'فرهادی' },
  { firstName: 'الهام', lastName: 'شریفی' },
  { firstName: 'پویا', lastName: 'اکبری' },
  { firstName: 'شیرین', lastName: 'یوسفی' },
] as const;

export type SeedDataProductTemplate = {
  name: string;
  description: string;
  type: ProductType;
  price: string;
  subscriptionDurationDays?: number;
  metadata?: Record<string, string>;
};

export const SEED_DATA_PRODUCTS: SeedDataProductTemplate[] = [
  {
    name: 'گزارش کارشناسی دیجیتال خودرو',
    description: 'گزارش دیجیتال کارشناسی بدنه و فنی خودرو',
    type: ProductType.DIGITAL,
    price: '450000',
    metadata: { format: 'pdf', category: 'inspection' },
  },
  {
    name: 'راهنمای نگهداری خودرو',
    description: 'راهنمای دیجیتال سرویس‌های دوره‌ای خودرو',
    type: ProductType.DIGITAL,
    price: '180000',
    metadata: { format: 'pdf', category: 'guide' },
  },
  {
    name: 'گزارش بررسی سلامت خودرو',
    description: 'گزارش دیجیتال سلامت موتور، گیربکس و سیستم برق',
    type: ProductType.DIGITAL,
    price: '390000',
    metadata: { format: 'pdf', category: 'health' },
  },
  {
    name: 'اشتراک یک‌ماهه خدمات خودرو',
    description: 'اشتراک ۳۰ روزه خدمات اسنپ کارفیکس',
    type: ProductType.SUBSCRIPTION,
    price: '980000',
    subscriptionDurationDays: 30,
  },
  {
    name: 'اشتراک سه‌ماهه خدمات خودرو',
    description: 'اشتراک ۹۰ روزه خدمات اسنپ کارفیکس',
    type: ProductType.SUBSCRIPTION,
    price: '2490000',
    subscriptionDurationDays: 90,
  },
  {
    name: 'اشتراک یک‌ساله خدمات خودرو',
    description: 'اشتراک ۳۶۵ روزه خدمات اسنپ کارفیکس',
    type: ProductType.SUBSCRIPTION,
    price: '7990000',
    subscriptionDurationDays: 365,
  },
  {
    name: 'فیلتر روغن',
    description: 'فیلتر روغن مناسب خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: '320000',
  },
  {
    name: 'روغن موتور',
    description: 'روغن موتور ۴ لیتری با گرانروی استاندارد',
    type: ProductType.PHYSICAL,
    price: '890000',
  },
  {
    name: 'لنت ترمز',
    description: 'لنت ترمز جلو مناسب خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: '1850000',
  },
  {
    name: 'فیلتر هوا',
    description: 'فیلتر هوای موتور',
    type: ProductType.PHYSICAL,
    price: '270000',
  },
  {
    name: 'شمع موتور',
    description: 'شمع موتور مناسب خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: '410000',
  },
  {
    name: 'تسمه تایم',
    description: 'تسمه تایم مناسب خودروهای سواری',
    type: ProductType.PHYSICAL,
    price: '1250000',
  },
];
