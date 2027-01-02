import { Body, Controller, Get, HttpCode, HttpException, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiConflictResponse, ApiExtraModels, ApiOkResponse, ApiTags, getSchemaPath } from '@nestjs/swagger';
import type { Request } from 'express';
import { Public } from './modules/auth/decorators/public.decorator.js';
import { AppService } from './app.service.js';
import { CreateSeedDataDto } from './modules/seed-data/dto/create-seed-data.dto.js';
import { SeedDataResponseDto } from './modules/seed-data/dto/seed-data-response.dto.js';
import { ApiCreateSeedData, ApiSeedData } from './modules/seed-data/seed-data.swagger.js';
import { SEED_DATA_RATE_LIMIT, SEED_DATA_RATE_LIMIT_WINDOW_MS } from './modules/seed-data/seed-data.constants.js';
import { RedisService } from './infrastructure/redis/redis.service.js';

@ApiTags('app')
@ApiExtraModels(SeedDataResponseDto)
@Controller()
export class AppController {
  constructor(private readonly appService: AppService, private readonly redis: RedisService) {}

  @Public()
  @Get()
  @ApiOkResponse({
    schema: {
      type: 'object',
      required: ['name', 'version', 'mode'],
      properties: {
        name: { type: 'string', example: 'orderflow' },
        version: { type: 'string', example: 'v1' },
        mode: {
          type: 'object',
          required: ['backend', 'workers'],
          properties: {
            backend: { type: 'boolean' },
            workers: { type: 'array', items: { type: 'string', enum: ['payment', 'digital', 'subscription', 'physical', 'outbox', 'recovery'] } },
          },
        },
      },
    },
  })
  getInfo() {
    return this.appService.getInfo();
  }

  @Public()
  @Post('seed-data')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiSeedData()
  @ApiCreateSeedData()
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
  @ApiOkResponse({
    schema: {
      type: 'object',
      required: ['running', 'lastResult'],
      properties: {
        running: { type: 'boolean' },
        startedAt: { type: 'string', format: 'date-time' },
        completedAt: { type: 'string', format: 'date-time' },
        durationMs: { type: 'number' },
        progress: {
          type: 'object',
          properties: {
            customers: { type: 'number' },
            products: { type: 'number' },
            orders: { type: 'number' },
          },
        },
        lastResult: {
          nullable: true,
          oneOf: [
            { $ref: getSchemaPath(SeedDataResponseDto) },
            { type: 'object', required: ['failure'], properties: { failure: { type: 'string' } } },
          ],
        },
      },
    },
  })
  getSeedDataStatus() {
    return this.appService.getSeedDataStatus();
  }
}
