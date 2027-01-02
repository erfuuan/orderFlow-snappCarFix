import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOkResponse, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator.js';
import { HealthService, type ReadinessReport } from './health.service.js';

const readinessSchema = {
  type: 'object' as const,
  required: ['status', 'checks'],
  properties: {
    status: { type: 'string' as const, enum: ['ok'] },
    checks: {
      type: 'object' as const,
      required: ['postgres', 'redis', 'rabbitmq'],
      properties: {
        postgres: { type: 'string' as const, enum: ['up', 'down'] },
        redis: { type: 'string' as const, enum: ['up', 'down'] },
        rabbitmq: { type: 'string' as const, enum: ['up', 'down'] },
      },
    },
  },
};

const unavailableSchema = {
  ...readinessSchema,
  properties: { ...readinessSchema.properties, status: { type: 'string' as const, enum: ['error'] } },
};

@Public()
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  @ApiOkResponse({
    description: 'The service and all dependencies are healthy',
    schema: {
      ...readinessSchema,
      required: [...readinessSchema.required, 'uptimeSeconds', 'timestamp'],
      properties: {
        ...readinessSchema.properties,
        uptimeSeconds: { type: 'number' },
        timestamp: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiServiceUnavailableResponse({
    description: 'At least one dependency is unavailable',
    schema: {
      ...unavailableSchema,
      required: [...unavailableSchema.required, 'uptimeSeconds', 'timestamp'],
      properties: {
        ...unavailableSchema.properties,
        uptimeSeconds: { type: 'number' },
        timestamp: { type: 'string', format: 'date-time' },
      },
    },
  })
  async overall() {
    const report = await this.health.checkReadiness();
    const body = { ...report, uptimeSeconds: Math.round(process.uptime()), timestamp: new Date().toISOString() };
    if (report.status !== 'ok') throw new ServiceUnavailableException(body);
    return body;
  }

  @Get('live')
  @ApiOkResponse({
    description: 'The process is running',
    schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['ok'] } } },
  })
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOkResponse({ description: 'PostgreSQL, Redis and RabbitMQ are available', schema: readinessSchema })
  @ApiServiceUnavailableResponse({ description: 'At least one dependency is unavailable', schema: unavailableSchema })
  async ready(): Promise<ReadinessReport> {
    const report = await this.health.checkReadiness();
    if (report.status !== 'ok') throw new ServiceUnavailableException(report);
    return report;
  }
}
