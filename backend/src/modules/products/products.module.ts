import { Module } from '@nestjs/common';
import { isBackendEnabled } from '../../common/app-mode.js';
import { ProductsController } from './products.controller.js';
import { ProductsService } from './products.service.js';

@Module({
  controllers: isBackendEnabled() ? [ProductsController] : [],
  providers: [ProductsService],
  exports: [ProductsService],
})
export class ProductsModule {}
