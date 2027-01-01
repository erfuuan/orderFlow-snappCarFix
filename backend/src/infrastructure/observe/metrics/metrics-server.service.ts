import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { describeError } from '../../../common/describe-error.js';
import { ENV_FILE } from '../../../config/env.validation.js';
import { METRICS_PATH } from './metrics.constants.js';
import { getAppMode } from '../../../common/app-mode.js';
import { MetricsService } from './metrics.service.js';
import { MetricsSnapshotService } from './metrics-snapshot.service.js';

@Injectable()
export class MetricsServerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(MetricsServerService.name);
  private server?: Server;
  private registrationPath?: string;
  private started = false;

  constructor(
    private readonly metrics: MetricsService,
    private readonly snapshot: MetricsSnapshotService,
    private readonly config: ConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.metrics.enabled) {
      this.logger.log('Application metrics are disabled');
      return;
    }
    if (this.started) return;
    this.started = true;

    const host = this.config.getOrThrow<string>('metrics.host');
    const configuredPort = this.config.getOrThrow<number>('metrics.port');

    this.server = createServer((request, response) => {
      const path = request.url?.split('?')[0] ?? '';
      if (request.method !== 'GET' || path !== METRICS_PATH) {
        response.statusCode = 404;
        response.end();
        return;
      }
      this.snapshot.refreshRuntimeGauges();
      this.metrics
        .metrics()
        .then((body) => {
          response.statusCode = 200;
          response.setHeader('Content-Type', this.metrics.contentType());
          response.end(body);
        })
        .catch((error: unknown) => {
          this.logger.warn(`Metrics scrape failed: ${describeError(error)}`);
          if (!response.headersSent) {
            response.statusCode = 500;
            response.end();
          }
        });
    });

    await new Promise<void>((finish) => {
      this.server!.once('error', (error) => {
        this.logger.error(`Metrics listener failed to start on ${host}:${configuredPort}: ${describeError(error)}`);
        this.server = undefined;
        finish();
      });
      this.server!.listen(configuredPort, host, () => {
        void (async () => {
        const address = this.server!.address();
        if (!address || typeof address === 'string') {
          this.logger.error('Metrics listener started without a usable TCP address');
          finish();
          return;
        }
        try {
          await this.register(address.port);
          this.logger.log(`Metrics listener started on ${host}:${address.port}${METRICS_PATH}`);
        } catch (error) {
          this.logger.error(`Metrics registration failed: ${describeError(error)}`);
          await new Promise<void>((closeResolve) => this.server!.close(() => closeResolve()));
          this.server = undefined;
        }
        finish();
        })();
      });
    });
  }

  async onApplicationShutdown(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.started = false;
    if (server) await new Promise<void>((done) => server.close(() => done()));
    if (this.registrationPath) {
      await rm(this.registrationPath, { force: true });
      this.registrationPath = undefined;
    }
    this.logger.log('Metrics listener stopped');
  }

  private targetsDirectory(): string {
    // ENV_FILE is anchored to the repository root in both src and dist layouts.
    return resolve(ENV_FILE, '..', 'deploy/monitoring/prometheus/targets');
  }

  private async register(port: number): Promise<void> {
    // Docker Prometheus scrapes service DNS names. File discovery is only for
    // host processes, whose ephemeral metrics ports must be registered.
    if (process.env.MONITORING_MODE === 'docker') return;
    const directory = this.targetsDirectory();
    await mkdir(directory, { recursive: true });
    await this.removeStaleRegistrations(directory);
    let backend = true;
    let workers: string[] = [];
    try {
      const mode = getAppMode();
      backend = mode.backend;
      workers = mode.workers;
    } catch {
      // Unit/in-process consumers without CLI flags are treated as backend mode.
    }
    const serviceName = backend ? (workers.length ? 'all' : 'backend') : (workers.join('-') || 'worker');
    const executionMode = process.env.MONITORING_MODE === 'docker' ? 'docker' : 'local';
    const instance = `${serviceName}-${process.pid}-${randomUUID()}`;
    const file = resolve(directory, `${instance}.json`);
    const target = [{ targets: [`${hostFor(executionMode)}:${port}`], labels: {
      execution_mode: executionMode,
      service_name: serviceName,
      instance,
      process: serviceName,
      pid: String(process.pid),
      process_start_time: processStartTime(process.pid),
    } }];
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(target, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    await rename(temporary, file);
    this.registrationPath = file;
  }

  private async removeStaleRegistrations(directory: string): Promise<void> {
    for (const name of await readdir(directory)) {
      if (!name.endsWith('.json')) continue;
      const file = resolve(directory, name);
      try {
        const content: unknown = JSON.parse(await readFile(file, 'utf8'));
        const first = Array.isArray(content) ? content[0] : undefined;
        const labels = first && typeof first === 'object' && 'labels' in first ? first.labels : undefined;
        const pidValue = labels && typeof labels === 'object' && 'pid' in labels ? labels.pid : undefined;
        const pid = typeof pidValue === 'string' ? Number(pidValue) : 0;
        // Never remove a file for a live PID. Dead PIDs are the only safe stale
        // cleanup signal on platforms without /proc (including macOS).
        if (pid && !isProcessAlive(pid)) await rm(file, { force: true });
      } catch { /* malformed or concurrently replaced files are safe to ignore */ }
    }
  }
}

function hostFor(mode: string): string { return mode === 'docker' ? 'host.docker.internal' : 'host.docker.internal'; }
function isProcessAlive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }
function processStartTime(pid: number): string {
  try { return statSync(`/proc/${pid}`).ctimeMs.toString(); } catch { return `${pid}`; }
}
