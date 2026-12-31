import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { isMetricsPath, normalizeHttpRoute } from './http-route.js';
import { monotonicSeconds } from './metrics.constants.js';
import { MetricsService } from './metrics.service.js';

@Injectable()
export class HttpMetricsMiddleware implements NestMiddleware {
  constructor(private readonly metrics: MetricsService) {}

  use(request: Request, response: Response, next: NextFunction): void {
    if (!this.metrics.enabled || isMetricsPath(request)) {
      next();
      return;
    }

    const method = request.method || 'UNKNOWN';
    const started = monotonicSeconds();
    let recorded = false;
    let inFlightRoute = 'unmatched';

    this.metrics.incHttpInFlight(method, inFlightRoute);

    const finish = (aborted: boolean) => {
      if (recorded) return;
      recorded = true;
      const route = normalizeHttpRoute(request);
      if (route !== inFlightRoute) {
        this.metrics.decHttpInFlight(method, inFlightRoute);
        inFlightRoute = route;
        this.metrics.incHttpInFlight(method, inFlightRoute);
      }
      this.metrics.decHttpInFlight(method, inFlightRoute);
      const statusCode = aborted && !response.writableEnded ? '499' : String(response.statusCode || 0);
      this.metrics.recordHttp(method, route, statusCode, Math.max(0, monotonicSeconds() - started));
    };

    response.once('finish', () => finish(false));
    response.once('close', () => finish(true));
    next();
  }
}
