import { Module } from '@nestjs/common';
import { isBackendEnabled } from '../../common/app-mode.js';
import { CustomersModule } from '../customers/customers.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { ProductsModule } from '../products/products.module.js';
import { SeedDataController } from './seed-data.controller.js';
import { SeedDataService } from './seed-data.service.js';

@Module({
  imports: [CustomersModule, ProductsModule, OrdersModule],
  controllers: isBackendEnabled() ? [SeedDataController] : [],
  providers: [SeedDataService],
})
export class SeedDataModule {}
