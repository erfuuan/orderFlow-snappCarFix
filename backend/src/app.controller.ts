import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiAcceptedResponse, ApiConflictResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public } from './modules/auth/decorators/public.decorator.js';
import { AppService } from './app.service.js';
import { CreateSeedDataDto } from './modules/seed-data/dto/create-seed-data.dto.js';
import { ApiCreateSeedData, ApiSeedData } from './modules/seed-data/seed-data.swagger.js';
import { SEED_DATA_RATE_LIMIT, SEED_DATA_RATE_LIMIT_WINDOW_MS } from './modules/seed-data/seed-data.constants.js';
import { RedisService } from './infrastructure/redis/redis.service.js';

@ApiTags('app')
@Controller()
export class AppController {
  constructor(private readonly appService: AppService, private readonly redis: RedisService) {}

  @Public()
  @Get()
  getInfo() {
    return this.appService.getInfo();
  }

  @Public()
  @Post('seed-data')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiSeedData()
  @ApiCreateSeedData()
  @ApiAcceptedResponse({ description: 'Seed generation started' })
  @ApiConflictResponse({ description: 'Seed generation is already running' })
  async createSeedData(@Body() dto: CreateSeedDataDto, @Req() request: Request) {
    if (dto?.clearExistingData) {
      const address = request.socket.remoteAddress;
      const loopback = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
      if (!loopback || request.header('x-confirm-reset') !== 'true') {
        throw new HttpException('Destructive seed reset requires a loopback request and X-Confirm-Reset: true', HttpStatus.FORBIDDEN);
      }
    }
    const key = `seed-data:${request.socket.remoteAddress || 'unknown'}`;
    if (!(await this.redis.consumeRateLimit(key, SEED_DATA_RATE_LIMIT, SEED_DATA_RATE_LIMIT_WINDOW_MS))) {
      throw new HttpException('Too many seed-data requests', HttpStatus.TOO_MANY_REQUESTS);
    }
    return this.appService.startSeedData(dto ?? {});
  }

  @Public()
  @Get('seed-data/status')
  @ApiSeedData()
  getSeedDataStatus() {
    return this.appService.getSeedDataStatus();
  }
}
