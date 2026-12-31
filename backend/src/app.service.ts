import { Injectable } from '@nestjs/common';
import { getAppMode } from './common/app-mode.js';

@Injectable()
export class AppService {
  getInfo() {
    return { name: 'orderflow', version: 'v1', mode: getAppMode() };
  }
}
