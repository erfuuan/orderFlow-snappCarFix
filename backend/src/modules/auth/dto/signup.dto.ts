import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { normalizeName, normalizePhone } from '../../../common/normalize.js';

export class SignupDto {
  @ApiProperty({ example: 'Erfan', minLength: 2, maxLength: 255 })
  @Transform(({ value }) => (typeof value === 'string' ? normalizeName(value) : value))
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  firstName!: string;

  @ApiProperty({ example: 'Karimi', minLength: 2, maxLength: 255 })
  @Transform(({ value }) => (typeof value === 'string' ? normalizeName(value) : value))
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  lastName!: string;

  @ApiProperty({ example: '09121234567' })
  @Transform(({ value }) => (typeof value === 'string' ? (normalizePhone(value) ?? value) : value))
  @IsString()
  @MaxLength(32)
  @Matches(/^\+?\d{8,15}$/, { message: 'phone must contain 8 to 15 digits' })
  phone!: string;

  @ApiProperty({ example: 'StrongPassword123', minLength: 8, maxLength: 128 })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}
