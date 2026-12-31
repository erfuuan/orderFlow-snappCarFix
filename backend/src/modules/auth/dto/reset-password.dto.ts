import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { normalizePhone, toLatinDigits } from '../../../common/normalize.js';

export class ResetPasswordDto {
  @ApiProperty({ example: '09121234567' })
  @Transform(({ value }) => (typeof value === 'string' ? (normalizePhone(value) ?? value) : value))
  @IsString()
  @MaxLength(32)
  @Matches(/^\+?\d{8,15}$/, { message: 'phone must contain 8 to 15 digits' })
  phone!: string;

  @ApiProperty({ example: '123456', minLength: 6, maxLength: 6 })
  @Transform(({ value }) => (typeof value === 'string' ? toLatinDigits(value).trim() : value))
  @IsString()
  @Matches(/^\d{6}$/, { message: 'otp must contain 6 digits' })
  otp!: string;

  @ApiProperty({ example: 'StrongPassword123', minLength: 8, maxLength: 128 })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}
