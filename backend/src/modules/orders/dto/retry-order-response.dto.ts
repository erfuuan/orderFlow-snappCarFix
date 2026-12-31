import { ApiProperty } from '@nestjs/swagger';
import { OrderStatus } from '../../../database/generated/client.js';

export class RetrySkippedItemDto {
  @ApiProperty({ format: 'uuid' })
  itemId!: string;

  @ApiProperty({ example: 'LIFETIME_ATTEMPT_LIMIT' })
  reason!: string;
}

export class RetryOrderResponseDto {
  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ enum: OrderStatus, example: OrderStatus.PROCESSING })
  status!: OrderStatus;

  @ApiProperty({ example: 1 })
  scheduledCount!: number;

  @ApiProperty({ type: [String], format: 'uuid' })
  scheduledItemIds!: string[];

  @ApiProperty({ type: [RetrySkippedItemDto] })
  skippedItems!: RetrySkippedItemDto[];
}
