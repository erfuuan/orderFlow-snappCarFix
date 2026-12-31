import { Global, Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createObserveModule } from '@nestjs/observe';
import { LoggerModule } from 'nestjs-pino';
import type { TransportSingleOptions } from 'pino';
import { getAppMode } from '../../common/app-mode.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import { HttpMetricsMiddleware } from './metrics/metrics.middleware.js';
import { MetricsServerService } from './metrics/metrics-server.service.js';
import { MetricsService } from './metrics/metrics.service.js';
import { MetricsSnapshotService } from './metrics/metrics-snapshot.service.js';
import { currentTraceIds } from './tracing/trace-context.js';
import { TracingLifecycle } from './tracing/tracing.lifecycle.js';

export const { ObserveModule: TelemetryModule, ObserveInstrument } = createObserveModule();

function describeMode(): string {
  const { backend, workers } = getAppMode();
  if (!backend) return workers.join(',');
  return workers.length > 0 ? 'all' : 'backend';
}

// pino-pretty is a dev dependency, so this transport must only be used in development.
const devTransport: TransportSingleOptions = {
  target: 'pino-pretty',
  options: {
    colorize: true,
    singleLine: true,
    translateTime: 'SYS:yyyy-mm-dd HH:MM:ss.l',
    messageFormat:
      '({service}:{mode}) {if context}[{context}] {end}{msg}{if req} {req.method} {req.url} {res.statusCode} {responseTime}ms{end}{if trace_id} trace_id={trace_id} span_id={span_id}{end}',
    // The fields shown in the message above are hidden here to avoid printing them twice.
    ignore: 'pid,hostname,service,mode,context,reqId,req,res,responseTime,trace_id,span_id',
  },
};

@Global()
@Module({
  imports: [
    // Telemetry is only sent when both Observe credentials are configured.
    TelemetryModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        enabled: Boolean(config.get<string>('observe.appKey') && config.get<string>('observe.appSecret')),
        appKey: config.get<string>('observe.appKey'),
        appSecret: config.get<string>('observe.appSecret'),
        serviceId: config.getOrThrow<string>('observe.serviceId'),
      }),
    }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        pinoHttp: {
          level: config.getOrThrow<string>('logLevel'),
          base: { service: 'orderflow', mode: describeMode() },
          ...(config.getOrThrow<string>('nodeEnv') === 'development' ? { transport: devTransport } : {}),
          quietReqLogger: true,
          mixin: () => currentTraceIds() ?? {},
          autoLogging: { ignore: (req) => req.url?.startsWith('/api/v1/health') ?? false },
          redact: {
            paths: [
              'req.headers.authorization',
              'password',
              'passwordHash',
              'accessToken',
              'otp',
              '*.password',
              '*.passwordHash',
              '*.accessToken',
              '*.otp',
            ],
            censor: '[Redacted]',
          },
          // Headers and query strings are left out so credentials never reach the logs.
          serializers: {
            req: (req: { id: unknown; method: string; url: string }) => ({
              id: req.id,
              method: req.method,
              url: req.url.split('?')[0],
            }),
            res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
          },
        },
      }),
    }),
    OutboxModule,
  ],
  providers: [MetricsService, MetricsServerService, MetricsSnapshotService, HttpMetricsMiddleware, TracingLifecycle],
  exports: [MetricsService],
})
export class ObserveModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(HttpMetricsMiddleware).forRoutes('{*path}');
  }
}
