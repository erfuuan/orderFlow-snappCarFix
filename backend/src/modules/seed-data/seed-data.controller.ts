import {
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request } from 'express';
import { describeError } from '../../common/describe-error.js';
import { RedisService } from '../../infrastructure/redis/redis.service.js';
import { Public } from '../auth/decorators/public.decorator.js';
import { CreateSeedDataDto } from './dto/create-seed-data.dto.js';
import { SEED_DATA_RATE_LIMIT, SEED_DATA_RATE_LIMIT_WINDOW_MS } from './seed-data.constants.js';
import { SeedDataService } from './seed-data.service.js';
import { ApiCreateSeedData, ApiSeedData } from './seed-data.swagger.js';

export function seedDataRateLimitKey(remoteAddress: string | undefined): string {
  return `seed-data:${remoteAddress || 'unknown'}`;
}

@Public()
@ApiSeedData()
@Controller('seed-data')
export class SeedDataController {
  private readonly logger = new Logger(SeedDataController.name);

  constructor(
    private readonly seedData: SeedDataService,
    private readonly redis: RedisService,
  ) {}

  @Post()
  @HttpCode(201)
  @ApiCreateSeedData()
  async create(@Body() dto: CreateSeedDataDto, @Req() request: Request) {
    await this.assertRateLimit(request.socket.remoteAddress);
    return this.seedData.generate(dto ?? {});
  }

  private async assertRateLimit(remoteAddress: string | undefined): Promise<void> {
    try {
      const allowed = await this.redis.consumeRateLimit(
        seedDataRateLimitKey(remoteAddress),
        SEED_DATA_RATE_LIMIT,
        SEED_DATA_RATE_LIMIT_WINDOW_MS,
      );
      if (!allowed) {
        throw new HttpException('Too many seed-data requests', HttpStatus.TOO_MANY_REQUESTS);
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.warn(`Seed data rate limit unavailable because Redis is unavailable: ${describeError(error)}`);
      throw new ServiceUnavailableException('Seed data generation is temporarily unavailable');
    }
  }
}
