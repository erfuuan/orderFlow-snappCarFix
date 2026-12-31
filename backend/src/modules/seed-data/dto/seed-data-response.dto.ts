import { ApiProperty } from '@nestjs/swagger';
export class SeedDataCountsDto {
  @ApiProperty({ example: 8 })
  customers!: number;

  @ApiProperty({ example: 10 })
  products!: number;

  @ApiProperty({ example: 16 })
  orders!: number;

  @ApiProperty({ example: 16 })
  payments!: number;

  @ApiProperty({ example: 24 })
  orderItems!: number;

  @ApiProperty({ example: 6 })
  shipments!: number;

  @ApiProperty({ example: 80 })
  orderEvents!: number;

  @ApiProperty({ example: 30 })
  processedMessages!: number;

  @ApiProperty({ example: 4 })
  inventories!: number;

  @ApiProperty({ example: 6 })
  inventoryReservations!: number;

  @ApiProperty({ example: 8 })
  digitalEntitlements!: number;

  @ApiProperty({ example: 5 })
  subscriptions!: number;

  @ApiProperty({ example: 5 })
  subscriptionActivations!: number;

  @ApiProperty({ example: 32 })
  outboxEvents!: number;
}

export class SeedDataRequestDto {
  @ApiProperty({ example: 8 })
  customers!: number;

  @ApiProperty({ example: 10 })
  products!: number;

  @ApiProperty({ example: 16 })
  orders!: number;
}

export class SeedDataResponseDto {
  @ApiProperty({ type: SeedDataRequestDto })
  requested!: SeedDataRequestDto;

  @ApiProperty({ type: SeedDataCountsDto, description: 'Rows created by this request. Existing records are preserved.' })
  created!: SeedDataCountsDto;

  @ApiProperty({ type: SeedDataCountsDto, description: 'Current row counts across all 14 application tables.' })
  totals!: SeedDataCountsDto;
}
