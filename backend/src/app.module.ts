import { DynamicModule, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { getAppMode } from './common/app-mode.js';
import configuration from './config/configuration.js';
import { ENV_FILE, validateEnv } from './config/env.validation.js';
import { DatabaseModule } from './database/database.module.js';
import { ObserveModule } from './infrastructure/observe/observe.module.js';
import { OutboxModule } from './infrastructure/outbox/outbox.module.js';
import { RabbitmqModule } from './infrastructure/rabbitmq/rabbitmq.module.js';
import { RedisModule } from './infrastructure/redis/redis.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { CustomersModule } from './modules/customers/customers.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { DigitalModule } from './modules/digital/digital.module.js';
import { FulfillmentModule } from './modules/fulfillment/fulfillment.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { InventoriesModule } from './modules/inventories/inventories.module.js';
import { OrderEventsModule } from './modules/order-events/order-events.module.js';
import { OrdersModule } from './modules/orders/orders.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { PhysicalModule } from './modules/physical/physical.module.js';
import { ProductsModule } from './modules/products/products.module.js';
import { SeedDataService } from './modules/seed-data/seed-data.service.js';
import { ShipmentsModule } from './modules/shipments/shipments.module.js';
import { SubscriptionsModule } from './modules/subscriptions/subscriptions.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [ENV_FILE, '.env', '../.env'],
      load: [configuration],
      validate: validateEnv,
    }),
    ObserveModule,
    DatabaseModule,
    RedisModule,
    RabbitmqModule,
    OutboxModule,
    CustomersModule,
    ProductsModule,
    InventoriesModule,
    OrdersModule,
    DashboardModule,
    ShipmentsModule,
    FulfillmentModule,
    DigitalModule,
    SubscriptionsModule,
    PhysicalModule,
    OrderEventsModule,
    PaymentsModule,
  ],
  providers: [AppService, SeedDataService],
})
export class AppModule {
  /** Adds the parts of the application that belong to the current process mode. */
  static forRoot(): DynamicModule {
    const { backend, workers } = getAppMode();
    return {
      module: AppModule,
      imports: [
        ...(backend ? [HealthModule, AuthModule] : []),
        // Each consumer or scheduled job is additionally gated on its own role with isWorkerEnabled().
        ...(workers.length > 0 ? [ScheduleModule.forRoot()] : []),
      ],
      controllers: backend ? [AppController] : [],
    };
  }
}


