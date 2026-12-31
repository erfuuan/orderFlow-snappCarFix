import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ListSubscriptionActivationsQueryDto } from './dto/list-subscription-activations-query.dto.js';
import { ListSubscriptionsQueryDto } from './dto/list-subscriptions-query.dto.js';
import { SubscriptionsService } from './subscriptions.service.js';
import {
  ApiGetSubscription,
  ApiListSubscriptionActivations,
  ApiListSubscriptions,
  ApiSubscriptions,
} from './subscriptions.swagger.js';

@ApiSubscriptions()
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(private readonly subscriptionsService: SubscriptionsService) {}

  @Get()
  @ApiListSubscriptions()
  list(@Query() query: ListSubscriptionsQueryDto) {
    return this.subscriptionsService.list(query);
  }

  @Get(':id/activations')
  @ApiListSubscriptionActivations()
  listActivations(@Param('id', ParseUUIDPipe) id: string, @Query() query: ListSubscriptionActivationsQueryDto) {
    return this.subscriptionsService.listActivations(id, query);
  }

  @Get(':id')
  @ApiGetSubscription()
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.subscriptionsService.getById(id);
  }
}
