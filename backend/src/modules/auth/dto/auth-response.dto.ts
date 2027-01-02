import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AuthCustomerDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Erfan' })
  firstName!: string;

  @ApiProperty({ example: 'Karimi' })
  lastName!: string;

  @ApiPropertyOptional({ type: String,  example: '09121234567', nullable: true })
  phone!: string | null;
}

export class AuthResponseDto {
  @ApiProperty({ example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' })
  accessToken!: string;

  @ApiProperty({ type: AuthCustomerDto })
  customer!: AuthCustomerDto;
}
