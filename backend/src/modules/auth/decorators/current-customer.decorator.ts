import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { AuthCustomerDto } from '../dto/auth-response.dto.js';

export type AuthenticatedRequest = {
  customer?: AuthCustomerDto;
};

export const CurrentCustomer = createParamDecorator((_data: unknown, context: ExecutionContext): AuthCustomerDto => {
  const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!request.customer) {
    throw new Error('Authenticated customer is missing from the request');
  }
  return request.customer;
});
