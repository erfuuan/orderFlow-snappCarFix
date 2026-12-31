import {
  Body,
  Controller,
  Get,
  Headers,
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
import { OrdersService } from './orders.service.js';
import { ApiCreateOrder, ApiGetOrder, ApiListOrders, ApiOrders } from './orders.swagger.js';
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
    private readonly redis: RedisService,
    private readonly config: ConfigService,
  ) {}

  @Post()
  @ApiCreateOrder()
  async create(
    @Body() dto: CreateOrderDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.assertCreateRateLimit(request.socket.remoteAddress);
    const correlationId = request.id === undefined ? undefined : String(request.id);
    const result = await this.ordersService.create(dto, idempotencyKey, { correlationId });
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
