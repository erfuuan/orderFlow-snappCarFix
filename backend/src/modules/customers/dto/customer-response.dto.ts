import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationMetaDto } from '../../../common/pagination.js';

export class CustomerResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'سارا' })
  firstName!: string;

  @ApiProperty({ example: 'محمدی' })
  lastName!: string;

  @ApiPropertyOptional({ type: String,  example: '09121234567', nullable: true })
  phone!: string | null;

  @ApiProperty({ example: '2026-12-30T16:00:00.000Z' })
  createdAt!: string;

  @ApiProperty({ example: '2026-12-30T16:00:00.000Z' })
  updatedAt!: string;
}

export class CustomerListResponseDto {
  @ApiProperty({ type: [CustomerResponseDto] })
  data!: CustomerResponseDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}
