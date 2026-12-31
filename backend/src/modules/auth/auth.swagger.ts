import { applyDecorators } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AuthCustomerDto, AuthResponseDto } from './dto/auth-response.dto.js';

const authExample = {
  accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.example',
  customer: {
    id: '11111111-1111-4111-8111-000000000099',
    firstName: 'Erfan',
    lastName: 'Karimi',
    phone: '09121234567',
  },
};

export const ApiAuth = () => applyDecorators(ApiTags('auth'));

export const ApiSignup = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Sign up a customer',
      description:
        'Creates a customer with an Argon2id password hash and returns a JWT access token. Existing phones are rejected, including seeded customers without a password.',
    }),
    ApiCreatedResponse({ description: 'Customer created and authenticated', type: AuthResponseDto, schema: { example: authExample } }),
    ApiBadRequestResponse({ description: 'Validation failed' }),
    ApiConflictResponse({ description: 'Phone is already registered' }),
    ApiTooManyRequestsResponse({ description: 'Signup rate limit exceeded' }),
  );

export const ApiLogin = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Log in a customer',
      description:
        'Verifies the password with Argon2id and returns a JWT access token. Invalid phone, invalid password, and customers without a password hash all return the same 401 message.',
    }),
    ApiOkResponse({ description: 'Authenticated', type: AuthResponseDto, schema: { example: authExample } }),
    ApiBadRequestResponse({ description: 'Validation failed' }),
    ApiUnauthorizedResponse({ description: 'Invalid phone or password' }),
    ApiTooManyRequestsResponse({ description: 'Login rate limit exceeded' }),
  );

export const ApiForgotPassword = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Request a password reset OTP',
      description:
        'Accepts a phone number and always returns the same success message. A 6-digit OTP is stored in Redis for 2 minutes when the phone belongs to a customer. Unknown phones do not reveal whether an account exists.',
    }),
    ApiOkResponse({
      description: 'Reset request accepted',
      schema: { example: { message: 'If this phone is registered, a reset code was sent' } },
    }),
    ApiBadRequestResponse({ description: 'Validation failed' }),
    ApiTooManyRequestsResponse({ description: 'Forgot-password rate limit exceeded' }),
    ApiServiceUnavailableResponse({ description: 'OTP storage is unavailable' }),
  );

export const ApiResetPassword = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Reset a password with an OTP',
      description:
        'Verifies the phone, OTP, and new password. A valid OTP is consumed atomically, the password is hashed with Argon2id, and existing access tokens are invalidated.',
    }),
    ApiOkResponse({
      description: 'Password updated',
      schema: { example: { message: 'Password updated' } },
    }),
    ApiBadRequestResponse({ description: 'Validation failed' }),
    ApiUnauthorizedResponse({ description: 'Invalid or expired OTP' }),
    ApiTooManyRequestsResponse({ description: 'Reset-password rate limit exceeded' }),
    ApiServiceUnavailableResponse({ description: 'OTP verification is unavailable' }),
  );

export const ApiCurrentCustomer = () =>
  applyDecorators(
    ApiBearerAuth('bearer'),
    ApiOperation({
      summary: 'Get the current authenticated customer',
      description: 'Requires a valid Bearer access token. The response never includes passwordHash.',
    }),
    ApiOkResponse({
      description: 'Authenticated customer',
      type: AuthCustomerDto,
      schema: { example: authExample.customer },
    }),
    ApiUnauthorizedResponse({ description: 'Missing, invalid, or expired access token' }),
  );
