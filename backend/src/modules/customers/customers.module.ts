import { Module } from '@nestjs/common';
import { isBackendEnabled } from '../../common/app-mode.js';
import { CustomersController } from './customers.controller.js';
import { CustomersService } from './customers.service.js';

@Module({
  controllers: isBackendEnabled() ? [CustomersController] : [],
  providers: [CustomersService],
  exports: [CustomersService],
})
export class CustomersModule {}
