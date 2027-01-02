import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { describeError } from '../../common/describe-error.js';
import { RedisService } from '../../infrastructure/redis/redis.service.js';
import { CurrentCustomer } from '../auth/decorators/current-customer.decorator.js';
import type { AuthCustomerDto } from '../auth/dto/auth-response.dto.js';
import { OrderCancelService } from './order-cancel.service.js';
import { OrderRetryService } from './order-retry.service.js';
import { OrdersService } from './orders.service.js';
import {
  ApiCancelOrder,
  ApiCreateOrder,
  ApiGetOrder,
  ApiListOrders,
  ApiOrders,
  ApiRetryOrder,
  ApiRetryOrderItem,
} from './orders.swagger.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { ListOrdersQueryDto } from './dto/list-orders-query.dto.js';

type RequestWithId = Request & { id?: string | number };

/** Rate-limit key uses the TCP peer address and ignores unverified proxy headers. */
export function orderCreateRateLimitKey(remoteAddress: string | undefined): string {
  return `orders-create:${remoteAddress || 'unknown'}`;
}

@ApiOrders()
@Controller('orders')
export class OrdersController {
  private readonly logger = new Logger(OrdersController.name);

  constructor(
    private readonly ordersService: OrdersService,
    private readonly orderRetry: OrderRetryService,
    private readonly orderCancel: OrderCancelService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
  ) {}

  @Post()
  @ApiCreateOrder()
  async create(
    @Body() dto: CreateOrderDto,
    @CurrentCustomer() customer: AuthCustomerDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.assertCreateRateLimit(request.socket.remoteAddress);
    const correlationId = request.id === undefined ? undefined : String(request.id);
    const result = await this.ordersService.create({ items: dto.items, customerId: customer.id }, idempotencyKey, { correlationId });
    response.status(result.created ? 201 : 200);
    return result.order;
  }

  @Get()
  @ApiListOrders()
  list(@Query() query: ListOrdersQueryDto) {
    return this.ordersService.list(query);
  }

  @Get(':id')
  @ApiGetOrder()
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.ordersService.getById(id);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiCancelOrder()
  cancelOrder(@Param('id', ParseUUIDPipe) id: string, @CurrentCustomer() customer: AuthCustomerDto) {
    return this.orderCancel.cancel(id, customer.id);
  }

  @Post(':id/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiRetryOrder()
  retryOrder(@Param('id', ParseUUIDPipe) id: string, @CurrentCustomer() customer: AuthCustomerDto) {
    return this.orderRetry.retryOrder(id, customer.id);
  }

  @Post(':id/items/:itemId/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiRetryOrderItem()
  retryItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @CurrentCustomer() customer: AuthCustomerDto,
  ) {
    return this.orderRetry.retryItem(id, itemId, customer.id);
  }

  private async assertCreateRateLimit(remoteAddress: string | undefined): Promise<void> {
    try {
      const allowed = await this.redis.consumeRateLimit(
        orderCreateRateLimitKey(remoteAddress),
        this.config.getOrThrow<number>('orderCreateRateLimit.limit'),
        this.config.getOrThrow<number>('orderCreateRateLimit.windowMs'),
      );
      if (!allowed) {
        throw new HttpException('Too many order creation requests', HttpStatus.TOO_MANY_REQUESTS);
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      // Redis is not required for order correctness. Fail open so creation and idempotency still work.
      this.logger.warn(`Order create rate limit skipped because Redis is unavailable: ${describeError(error)}`);
    }
  }
}
