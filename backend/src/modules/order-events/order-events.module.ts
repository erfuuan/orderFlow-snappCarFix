import { Module } from '@nestjs/common';
import { isBackendEnabled } from '../../common/app-mode.js';
import { OrderEventsController } from './order-events.controller.js';
import { OrderEventsService } from './order-events.service.js';

@Module({
  controllers: isBackendEnabled() ? [OrderEventsController] : [],
  providers: [OrderEventsService],
  exports: [OrderEventsService],
})
export class OrderEventsModule {}
