import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { normalizeName, normalizePhone } from '../../../common/normalize.js';

export class CreateCustomerDto {
  @ApiProperty({ example: 'سارا', minLength: 2, maxLength: 255 })
  @Transform(({ value }) => (typeof value === 'string' ? normalizeName(value) : value))
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  firstName!: string;

  @ApiProperty({ example: 'محمدی', minLength: 2, maxLength: 255 })
  @Transform(({ value }) => (typeof value === 'string' ? normalizeName(value) : value))
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  lastName!: string;

  @ApiPropertyOptional({ type: String,  example: '09121234567', nullable: true })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? (normalizePhone(value) ?? undefined) : value))
  @IsString()
  @MaxLength(32)
  @Matches(/^\+?\d{8,15}$/, { message: 'phone must contain 8 to 15 digits' })
  phone?: string;
}
