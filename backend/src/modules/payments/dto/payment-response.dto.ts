import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationMetaDto } from '../../../common/pagination.js';
import { PaymentStatus } from '../../../database/generated/client.js';

export class PaymentListItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ example: '1570000' })
  amount!: string;

  @ApiProperty({ enum: PaymentStatus })
  status!: PaymentStatus;

  @ApiProperty()
  reference!: string;

  @ApiProperty()
  attempts!: number;

  @ApiProperty()
  reconciliationAttempts!: number;

  @ApiPropertyOptional({ type: String,  nullable: true })
  failureReason!: string | null;

  @ApiPropertyOptional({ type: String,  nullable: true })
  paidAt!: string | null;

  @ApiPropertyOptional({ type: String,  nullable: true })
  nextRetryAt!: string | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class PaymentListResponseDto {
  @ApiProperty({ type: [PaymentListItemDto] })
  data!: PaymentListItemDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}
