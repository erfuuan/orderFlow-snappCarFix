import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Logger, Post, Req } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { describeError } from '../../common/describe-error.js';
import { RedisService } from '../../infrastructure/redis/redis.service.js';
import { AuthService } from './auth.service.js';
import { ApiAuth, ApiCurrentCustomer, ApiLogin, ApiSignup } from './auth.swagger.js';
import { CurrentCustomer } from './decorators/current-customer.decorator.js';
import { Public } from './decorators/public.decorator.js';
import type { AuthCustomerDto } from './dto/auth-response.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { SignupDto } from './dto/signup.dto.js';

export function authRateLimitKey(action: 'login' | 'signup', remoteAddress: string | undefined): string {
  return `auth-${action}:${remoteAddress || 'unknown'}`;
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

  @Get('me')
  @ApiCurrentCustomer()
  me(@CurrentCustomer() customer: AuthCustomerDto) {
    return this.authService.getCurrentCustomer(customer.id);
  }

  private async assertRateLimit(action: 'login' | 'signup', remoteAddress: string | undefined): Promise<void> {
    try {
      const allowed = await this.redis.consumeRateLimit(
        authRateLimitKey(action, remoteAddress),
        this.config.getOrThrow<number>(action === 'login' ? 'authLoginRateLimit.limit' : 'authSignupRateLimit.limit'),
        this.config.getOrThrow<number>('authRateLimit.windowMs'),
      );
      if (!allowed) {
        throw new HttpException(`Too many ${action} requests`, HttpStatus.TOO_MANY_REQUESTS);
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.warn(`Auth ${action} rate limit skipped because Redis is unavailable: ${describeError(error)}`);
    }
  }
}
