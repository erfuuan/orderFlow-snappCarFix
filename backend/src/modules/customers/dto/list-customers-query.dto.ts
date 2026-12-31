import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination.js';

export class ListCustomersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Search by first name, last name, or phone', example: 'سارا' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  search?: string;
}
