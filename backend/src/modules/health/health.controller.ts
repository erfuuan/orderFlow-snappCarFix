import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOkResponse, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator.js';
import { HealthService, type ReadinessReport } from './health.service.js';

@Public()
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  @ApiOkResponse({ description: 'The service and all dependencies are healthy' })
  @ApiServiceUnavailableResponse({ description: 'At least one dependency is unavailable' })
  async overall() {
    const report = await this.health.checkReadiness();
    const body = { ...report, uptimeSeconds: Math.round(process.uptime()), timestamp: new Date().toISOString() };
    if (report.status !== 'ok') throw new ServiceUnavailableException(body);
    return body;
  }

  @Get('live')
  @ApiOkResponse({ description: 'The process is running' })
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOkResponse({ description: 'PostgreSQL, Redis and RabbitMQ are available' })
  @ApiServiceUnavailableResponse({ description: 'At least one dependency is unavailable' })
  async ready(): Promise<ReadinessReport> {
    const report = await this.health.checkReadiness();
    if (report.status !== 'ok') throw new ServiceUnavailableException(report);
    return report;
  }
}
