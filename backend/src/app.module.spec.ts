import { type Type } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { Test, type TestingModule } from '@nestjs/testing';
import { Worker } from './common/app-mode.js';
import configuration from './config/configuration.js';
import { ENV_FILE, validateEnv } from './config/env.validation.js';

const testEnv = {
  LOG_LEVEL: 'silent',
  POSTGRES_HOST: 'localhost',
  POSTGRES_PORT: '5432',
  POSTGRES_USER: 'user',
  POSTGRES_PASSWORD: 'secret',
  POSTGRES_DB: 'db',
  REDIS_HOST: 'localhost',
  REDIS_PORT: '6379',
  REDIS_PASSWORD: 'secret',
  RABBITMQ_HOST: 'localhost',
  RABBITMQ_PORT: '5672',
  RABBITMQ_USER: 'user',
  RABBITMQ_PASSWORD: 'secret',
};

// Feature modules read the process mode when imported, so each case needs a fresh module graph.
async function loadModules(flag: string) {
  process.argv = ['node', 'main.js', flag];
  vi.resetModules();
  return {
    ...(await import('./app.module.js')),
    ...(await import('./app.controller.js')),
    ...(await import('./modules/customers/customers.module.js')),
    ...(await import('./modules/customers/customers.controller.js')),
    ...(await import('./modules/customers/customers.service.js')),
    ...(await import('./modules/orders/orders.module.js')),
    ...(await import('./modules/orders/orders.controller.js')),
    ...(await import('./modules/orders/orders.service.js')),
    ...(await import('./modules/dashboard/dashboard.module.js')),
    ...(await import('./modules/dashboard/dashboard.controller.js')),
    ...(await import('./modules/dashboard/dashboard.service.js')),
    ...(await import('./modules/products/products.module.js')),
    ...(await import('./modules/products/products.controller.js')),
    ...(await import('./modules/products/products.service.js')),
    ...(await import('./modules/seed-data/seed-data.module.js')),
    ...(await import('./modules/seed-data/seed-data.service.js')),
    ...(await import('./modules/payments/payments.module.js')),
    ...(await import('./modules/payments/payments.controller.js')),
    ...(await import('./modules/payments/payments.service.js')),
    ...(await import('./modules/payments/payment-consumer.js')),
    ...(await import('./modules/payments/payment-recovery.service.js')),
    ...(await import('./modules/shipments/shipments.module.js')),
    ...(await import('./modules/shipments/shipments.controller.js')),
    ...(await import('./modules/shipments/shipments.service.js')),
    ...(await import('./modules/inventories/inventories.module.js')),
    ...(await import('./modules/inventories/inventories.controller.js')),
    ...(await import('./modules/inventories/inventories.service.js')),
    ...(await import('./modules/digital/digital.module.js')),
    ...(await import('./modules/digital/digital.controller.js')),
    ...(await import('./modules/digital/digital.service.js')),
    ...(await import('./modules/digital/digital-consumer.js')),
    ...(await import('./modules/fulfillment/fulfillment.module.js')),
    ...(await import('./modules/fulfillment/fulfillment.service.js')),
    ...(await import('./modules/fulfillment/fulfillment-recovery.service.js')),
    ...(await import('./modules/orders/order-finalization.service.js')),
    ...(await import('./modules/subscriptions/subscriptions.module.js')),
    ...(await import('./modules/subscriptions/subscriptions.controller.js')),
    ...(await import('./modules/subscriptions/subscriptions.service.js')),
    ...(await import('./modules/subscriptions/subscription-consumer.js')),
    ...(await import('./modules/physical/physical.module.js')),
    ...(await import('./modules/physical/physical.service.js')),
    ...(await import('./modules/physical/physical-consumer.js')),
    ...(await import('./modules/order-events/order-events.module.js')),
    ...(await import('./modules/order-events/order-events.controller.js')),
    ...(await import('./modules/order-events/order-events.service.js')),
    ...(await import('./infrastructure/redis/redis.module.js')),
    ...(await import('./infrastructure/rabbitmq/rabbitmq.module.js')),
    ...(await import('./infrastructure/outbox/outbox.module.js')),
    ...(await import('./infrastructure/outbox/services/outbox.service.js')),
    ...(await import('./infrastructure/outbox/services/outbox-publisher.service.js')),
    ...(await import('./database/database.module.js')),
  };
}


describe('AppModule', () => {
  const originalArgv = process.argv;
  let moduleRef: TestingModule | undefined;

  const isRegistered = (token: Type) => {
    try {
      return moduleRef!.get(token) instanceof token;
    } catch {
      return false;
    }
  };

  beforeEach(() => {
    for (const [key, value] of Object.entries(testEnv)) vi.stubEnv(key, value);
  });

  afterEach(async () => {
    await moduleRef?.close();
    moduleRef = undefined;
    process.argv = originalArgv;
    vi.unstubAllEnvs();
  });

  const modes: [flag: string, backend: boolean, outbox: boolean, payment: boolean, recovery: boolean, digital: boolean, subscription: boolean, physical: boolean][] = [
    ['--all', true, true, true, true, true, true, true],
    ['--worker', false, true, true, true, true, true, true],
    ['--backend', true, false, false, false, false, false, false],
    ...Object.values(Worker).map((worker): [string, boolean, boolean, boolean, boolean, boolean, boolean, boolean] => [
      `--worker-${worker}`,
      false,
      worker === Worker.OUTBOX,
      worker === Worker.PAYMENT,
      worker === Worker.RECOVERY,
      worker === Worker.DIGITAL,
      worker === Worker.SUBSCRIPTION,
      worker === Worker.PHYSICAL,
    ]),
  ];

  it.each(modes)('registers the right providers for %s', async (flag, backend, outbox, payment, recovery, digital, subscription, physical) => {
    const m = await loadModules(flag);
    moduleRef = await Test.createTestingModule({ imports: [m.AppModule.forRoot()] }).compile();

    expect(isRegistered(m.CustomersService)).toBe(true);
    expect(isRegistered(m.ProductsService)).toBe(true);
    expect(isRegistered(m.InventoriesService)).toBe(true);
    expect(isRegistered(m.OrdersService)).toBe(true);
    expect(isRegistered(m.DashboardService)).toBe(true);
    expect(isRegistered(m.ShipmentsService)).toBe(true);
    expect(isRegistered(m.DigitalService)).toBe(true);
    expect(isRegistered(m.SubscriptionsService)).toBe(true);
    expect(isRegistered(m.OrderEventsService)).toBe(true);
    expect(isRegistered(m.PaymentsService)).toBe(true);
    expect(isRegistered(m.OutboxService)).toBe(true);
    expect(isRegistered(m.CustomersController)).toBe(backend);
    expect(isRegistered(m.ProductsController)).toBe(backend);
    expect(isRegistered(m.SeedDataService)).toBe(true);
    expect(isRegistered(m.AppController)).toBe(backend);
    expect(isRegistered(m.InventoriesController)).toBe(backend);
    expect(isRegistered(m.OrdersController)).toBe(backend);
    expect(isRegistered(m.DashboardController)).toBe(backend);
    expect(isRegistered(m.ShipmentsController)).toBe(backend);
    expect(isRegistered(m.DigitalController)).toBe(backend);
    expect(isRegistered(m.SubscriptionsController)).toBe(backend);
    expect(isRegistered(m.OrderEventsController)).toBe(backend);
    expect(isRegistered(m.PaymentsController)).toBe(backend);
    expect(isRegistered(m.OutboxPublisherService)).toBe(outbox);
    expect(isRegistered(m.PaymentConsumer)).toBe(payment);
    expect(isRegistered(m.PaymentRecoveryService)).toBe(recovery);
    expect(isRegistered(m.DigitalConsumer)).toBe(digital);
    expect(isRegistered(m.SubscriptionConsumer)).toBe(subscription);
    expect(isRegistered(m.PhysicalService)).toBe(true);
    expect(isRegistered(m.PhysicalConsumer)).toBe(physical);
    expect(isRegistered(m.FulfillmentRecoveryService)).toBe(recovery);
    expect(isRegistered(m.FulfillmentService)).toBe(true);
    expect(isRegistered(m.OrderFinalizationService)).toBe(true);
  });

  it('exports the core services to other modules', async () => {
    const m = await loadModules('--all');

    const services = [
      m.CustomersService,
      m.ProductsService,
      m.InventoriesService,
      m.OrdersService,
      m.DashboardService,
      m.ShipmentsService,
      m.DigitalService,
      m.SubscriptionsService,
      m.OrderEventsService,
      m.PaymentsService,
      m.OutboxService,
    ];
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: [ENV_FILE, '.env', '../.env'],
          load: [configuration],
          validate: validateEnv,
        }),
        m.DatabaseModule,
        m.RedisModule,
        ScheduleModule.forRoot(),
        m.CustomersModule,
        m.ProductsModule,
        m.InventoriesModule,
        m.OrdersModule,
        m.DashboardModule,
        m.ShipmentsModule,
        m.FulfillmentModule,
        m.DigitalModule,
        m.SubscriptionsModule,
        m.OrderEventsModule,
        m.PaymentsModule,
        m.RabbitmqModule,
        m.OutboxModule,
      ],
      providers: [{ provide: 'consumer', inject: services, useFactory: (...injected: object[]) => injected }],
    }).compile();

    const injected = moduleRef.get<object[]>('consumer');
    services.forEach((service, index) => expect(injected[index]).toBeInstanceOf(service));
  });
});
