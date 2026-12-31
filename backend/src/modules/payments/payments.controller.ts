import { Controller, Get, Query } from '@nestjs/common';
import { ListPaymentsQueryDto } from './dto/list-payments-query.dto.js';
import { ApiListPayments, ApiPayments } from './payments.swagger.js';
import { PaymentsService } from './payments.service.js';

@ApiPayments()
@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Get()
  @ApiListPayments()
  list(@Query() query: ListPaymentsQueryDto) {
    return this.paymentsService.list(query);
  }
}
