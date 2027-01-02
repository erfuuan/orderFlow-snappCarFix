import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { normalizeName, normalizePhone } from '../../../common/normalize.js';

export class UpdateCustomerDto {
  @ApiPropertyOptional({ example: 'سارا' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? normalizeName(value) : value))
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  firstName?: string;

  @ApiPropertyOptional({ example: 'محمدی' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? normalizeName(value) : value))
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  lastName?: string;

  @ApiPropertyOptional({ type: String,  example: '09121234567', nullable: true })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === null) return null;
    if (typeof value === 'string') return normalizePhone(value);
    return value;
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(32)
  @Matches(/^\+?\d{8,15}$/, { message: 'phone must contain 8 to 15 digits' })
  phone?: string | null;
}
