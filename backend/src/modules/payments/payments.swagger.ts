import { applyDecorators } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PaymentListResponseDto } from './dto/payment-response.dto.js';

export const ApiPayments = () => applyDecorators(ApiTags('payments'));

export const ApiListPayments = () =>
  applyDecorators(
    ApiOperation({
      summary: 'List payments',
      description: 'Returns persisted payment records. Amounts are integer strings in Iranian Toman.',
    }),
    ApiOkResponse({ type: PaymentListResponseDto }),
  );
