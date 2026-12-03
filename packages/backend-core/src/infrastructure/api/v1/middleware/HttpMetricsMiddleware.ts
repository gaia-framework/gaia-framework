import { injectable, inject } from 'inversify';
import { Request, Response, NextFunction } from 'express';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { MetricsService } from '../../../../core/domain/ports/metrics/MetricsService.js';
import { onResponseLifecycleComplete } from '../../../../core/infrastructure/api/v1/middleware/responseLifecycle.js';
import { sanitizeRequestPathForObservability } from '../../../../shared/http/sanitizeRequestPathForObservability.js';

@injectable()
export class HttpMetricsMiddleware {
  constructor(
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService
  ) { }

  public middleware = (req: Request, res: Response, next: NextFunction) => {
    const start = process.hrtime.bigint();
    const routeLabel = sanitizeRequestPathForObservability(
      req.baseUrl && req.route && req.route.path
        ? req.baseUrl + req.route.path
        : req.route?.path || req.path,
    );

    // Active requests
    this.metricsService.incrementActiveRequests(routeLabel, req.method);

    // Request size (if available)
    const reqSize = parseInt(req.headers['content-length'] as string) || 0;
    this.metricsService.recordRequestSize(routeLabel, req.method, reqSize);

    onResponseLifecycleComplete(res, ({ reason, statusCode }) => {
      const end = process.hrtime.bigint();
      const durationInSeconds = Number(end - start) / 1e9;
      const finalStatusCode = reason === 'close' ? 499 : statusCode;

      this.metricsService.recordRequestDuration(
        durationInSeconds,
        routeLabel,
        req.method,
        finalStatusCode
      );

      // Response size (if available)
      const resSize = parseInt(res.getHeader('content-length') as string) || 0;
      this.metricsService.recordResponseSize(routeLabel, req.method, resSize);

      // Error counter
      if (finalStatusCode >= 400) {
        this.metricsService.incrementError(routeLabel, req.method, finalStatusCode);
      }

      // Decrement active requests
      this.metricsService.decrementActiveRequests(routeLabel, req.method);
    });

    next();
  };
}
