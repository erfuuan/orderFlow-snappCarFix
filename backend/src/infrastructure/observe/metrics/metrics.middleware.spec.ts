import type { NextFunction, Request, Response } from 'express';
import { EventEmitter } from 'node:events';
import { HttpMetricsMiddleware } from './metrics.middleware.js';
import type { MetricsService } from './metrics.service.js';

describe('HttpMetricsMiddleware', () => {
  it('records a completed request once and decrements in-flight', () => {
    const metrics = {
      enabled: true,
      incHttpInFlight: vi.fn(),
      decHttpInFlight: vi.fn(),
      recordHttp: vi.fn(),
    };
    const middleware = new HttpMetricsMiddleware(metrics as unknown as MetricsService);
    const request = { method: 'GET', path: '/api/v1/health/live', url: '/api/v1/health/live' } as Request;
    const response = Object.assign(new EventEmitter(), { statusCode: 200, writableEnded: true }) as unknown as Response;
    const next = vi.fn() as NextFunction;

    middleware.use(request, response, next);
    (response as unknown as EventEmitter).emit('finish');
    (response as unknown as EventEmitter).emit('close');

    expect(next).toHaveBeenCalledOnce();
    expect(metrics.recordHttp).toHaveBeenCalledOnce();
    expect(metrics.decHttpInFlight).toHaveBeenCalled();
  });

  it('skips the dedicated metrics path', () => {
    const metrics = { enabled: true, incHttpInFlight: vi.fn() };
    const middleware = new HttpMetricsMiddleware(metrics as unknown as MetricsService);
    const next = vi.fn() as NextFunction;
    middleware.use({ method: 'GET', path: '/metrics' } as Request, {} as Response, next);
    expect(metrics.incHttpInFlight).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledOnce();
  });
});
