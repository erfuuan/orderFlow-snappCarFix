import { Injectable } from '@nestjs/common';
import { getAppMode } from './common/app-mode.js';
import { SeedDataService } from './modules/seed-data/seed-data.service.js';
import type { CreateSeedDataDto } from './modules/seed-data/dto/create-seed-data.dto.js';

@Injectable()
export class AppService {
  constructor(private readonly seedData: SeedDataService) {}

  getInfo() {
    return { name: 'orderflow', version: 'v1', mode: getAppMode() };
  }

  startSeedData(dto: CreateSeedDataDto = {}) {
    return this.seedData.start(dto);
  }

  getSeedDataStatus() {
    return this.seedData.status();
  }
}
