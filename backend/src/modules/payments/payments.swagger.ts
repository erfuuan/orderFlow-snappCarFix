import { applyDecorators } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { PaymentListResponseDto } from './dto/payment-response.dto.js';

export const ApiPayments = () =>
  applyDecorators(
    ApiTags('payments'),
    ApiBearerAuth('bearer'),
    ApiUnauthorizedResponse({ description: 'Bearer authentication required' }),
  );

export const ApiListPayments = () =>
  applyDecorators(
    ApiOperation({
      summary: 'List payments',
      description: 'Returns persisted payment records. Amounts are integer strings in Iranian Toman.',
    }),
    ApiOkResponse({ type: PaymentListResponseDto }),
  );
