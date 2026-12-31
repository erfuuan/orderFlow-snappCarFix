import { startTracing } from './infrastructure/observe/tracing/tracing.sdk.js';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger as PinoLogger } from 'nestjs-pino';
import { pino } from 'pino';
import { getAppMode, isBackendEnabled } from './common/app-mode.js';
import { configureHttpApp } from './common/http-app.js';
import { loadEnv } from './config/env.validation.js';
import { ObserveInstrument } from './infrastructure/observe/observe.module.js';

const options = { bufferLogs: true, abortOnError: false, instrument: ObserveInstrument };
const shutdownSignals = ['SIGINT', 'SIGTERM'];

async function bootstrap(): Promise<void> {
  // Fallback when the process was started without --import. Auto-instrumentation
  // still requires the preload launcher so instrumented libraries load afterwards.
  startTracing();
  // Validate flags before feature modules read them at import time.
  getAppMode();
  loadEnv();
  const { AppModule } = await import('./app.module.js');
  const rootModule = AppModule.forRoot();

  if (isBackendEnabled()) {
    const app = await NestFactory.create<NestExpressApplication>(rootModule, options);
    app.useLogger(app.get(PinoLogger));
    app.enableShutdownHooks(shutdownSignals, { useProcessExit: true });
    configureHttpApp(app);

    const port = app.get(ConfigService).getOrThrow<number>('port');
    await app.listen(port, '0.0.0.0');
    Logger.log(`HTTP server listening on 0.0.0.0:${port}`, 'Bootstrap');
    return;
  }

  const app = await NestFactory.createApplicationContext(rootModule, options);
  app.useLogger(app.get(PinoLogger));
  app.enableShutdownHooks(shutdownSignals, { useProcessExit: true });
  Logger.log(`Worker started without HTTP server: ${getAppMode().workers.join(', ')}`, 'Bootstrap');
}

try {
  await bootstrap();
} catch (error) {
  pino({ base: { service: 'orderflow' } }).fatal({ err: error }, 'Failed to start OrderFlow');
  process.exit(1);
}
