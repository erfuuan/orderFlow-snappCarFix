import { Module } from '@nestjs/common';
import { isBackendEnabled } from '../../common/app-mode.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';

@Module({
  controllers: isBackendEnabled() ? [DashboardController] : [],
  providers: [DashboardService],
  exports: [DashboardService],
})
export class DashboardModule {}
