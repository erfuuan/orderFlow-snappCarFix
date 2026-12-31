import { Controller } from '@nestjs/common';
import { ApiOrderEvents } from './order-events.swagger.js';

@ApiOrderEvents()
@Controller('order-events')
export class OrderEventsController {}
