import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { describeError } from '../../common/describe-error.js';
import { RedisService } from '../../infrastructure/redis/redis.service.js';
import { AuthService } from './auth.service.js';
import {
  ApiAuth,
  ApiCurrentCustomer,
  ApiForgotPassword,
  ApiLogin,
  ApiResetPassword,
  ApiSignup,
} from './auth.swagger.js';
import { CurrentCustomer } from './decorators/current-customer.decorator.js';
import { Public } from './decorators/public.decorator.js';
import type { AuthCustomerDto } from './dto/auth-response.dto.js';
import { ForgotPasswordDto } from './dto/forgot-password.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { SignupDto } from './dto/signup.dto.js';

type AuthRateLimitAction = 'login' | 'signup' | 'forgot-password' | 'reset-password';

export function authRateLimitKey(action: AuthRateLimitAction, remoteAddress: string | undefined): string {
  return `auth-${action}:${remoteAddress || 'unknown'}`;
}

export function passwordResetPhoneRateLimitKey(phone: string): string {
  return `auth-forgot-phone:${phone}`;
}

@ApiAuth()
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly authService: AuthService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @Post('signup')
  @ApiSignup()
  async signup(@Body() dto: SignupDto, @Req() request: Request) {
    await this.assertRateLimit('signup', request.socket.remoteAddress);
    return this.authService.signup(dto);
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiLogin()
  async login(@Body() dto: LoginDto, @Req() request: Request) {
    await this.assertRateLimit('login', request.socket.remoteAddress);
    return this.authService.login(dto);
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(200)
  @ApiForgotPassword()
  async forgotPassword(@Body() dto: ForgotPasswordDto, @Req() request: Request) {
    await this.assertRateLimit('forgot-password', request.socket.remoteAddress);
    await this.assertPhoneRateLimit(dto.phone);
    return this.authService.forgotPassword(dto);
  }

  @Public()
  @Post('reset-password')
  @HttpCode(200)
  @ApiResetPassword()
  async resetPassword(@Body() dto: ResetPasswordDto, @Req() request: Request) {
    await this.assertRateLimit('reset-password', request.socket.remoteAddress);
    return this.authService.resetPassword(dto);
  }

  @Get('me')
  @ApiCurrentCustomer()
  me(@CurrentCustomer() customer: AuthCustomerDto) {
    return this.authService.getCurrentCustomer(customer.id);
  }

  private async assertRateLimit(action: AuthRateLimitAction, remoteAddress: string | undefined): Promise<void> {
    try {
      const allowed = await this.redis.consumeRateLimit(
        authRateLimitKey(action, remoteAddress),
        this.rateLimitFor(action),
        this.config.getOrThrow<number>('authRateLimit.windowMs'),
      );
      if (!allowed) {
        throw new HttpException(`Too many ${action} requests`, HttpStatus.TOO_MANY_REQUESTS);
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.warn(`Auth ${action} rate limit unavailable because Redis is unavailable: ${describeError(error)}`);
      throw new ServiceUnavailableException('Authentication is temporarily unavailable');
    }
  }

  private async assertPhoneRateLimit(phone: string): Promise<void> {
    try {
      const allowed = await this.redis.consumeRateLimit(
        passwordResetPhoneRateLimitKey(phone),
        this.config.getOrThrow<number>('authSignupRateLimit.limit'),
        this.config.getOrThrow<number>('authRateLimit.windowMs'),
      );
      if (!allowed) {
        throw new HttpException('Too many forgot-password requests', HttpStatus.TOO_MANY_REQUESTS);
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.warn(
        `Auth forgot-password phone rate limit unavailable because Redis is unavailable: ${describeError(error)}`,
      );
      throw new ServiceUnavailableException('Authentication is temporarily unavailable');
    }
  }

  private rateLimitFor(action: AuthRateLimitAction): number {
    if (action === 'login' || action === 'reset-password') {
      return this.config.getOrThrow<number>('authLoginRateLimit.limit');
    }
    return this.config.getOrThrow<number>('authSignupRateLimit.limit');
  }
}
