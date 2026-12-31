import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createObserveModule } from '@nestjs/observe';
import { LoggerModule } from 'nestjs-pino';
import type { TransportSingleOptions } from 'pino';
import { getAppMode } from '../../common/app-mode.js';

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
      '({service}:{mode}) {if context}[{context}] {end}{msg}{if req} {req.method} {req.url} {res.statusCode} {responseTime}ms{end}',
    // The fields shown in the message above are hidden here to avoid printing them twice.
    ignore: 'pid,hostname,service,mode,context,reqId,req,res,responseTime',
  },
};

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
          autoLogging: { ignore: (req) => req.url?.startsWith('/api/v1/health') ?? false },
          redact: {
            paths: [
              'req.headers.authorization',
              'password',
              'passwordHash',
              'accessToken',
              '*.password',
              '*.passwordHash',
              '*.accessToken',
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
  ],
})
export class ObserveModule { }
