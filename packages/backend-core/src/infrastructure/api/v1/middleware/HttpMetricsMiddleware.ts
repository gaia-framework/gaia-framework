import { injectable, inject } from 'inversify';
import { Request, Response, NextFunction } from 'express';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { MetricsService } from '../../../../core/domain/ports/metrics/MetricsService.js';
import { onResponseLifecycleComplete } from '../../../../core/infrastructure/api/v1/middleware/responseLifecycle.js';

// The router has not matched a template on entry. Never label metrics with raw URLs or IDs.
function routeTemplate(req: Request): string {
  const path: unknown = req.route?.path;
  if (typeof path !== 'string') return 'unmatched';

  // Include static mounts for nested routers while excluding resolved dynamic parameters.
  const mount = req.baseUrl ?? '';
  const segments = mount.split('/').filter(Boolean);
  const safe = segments.every(segment => /^[a-z][a-z-]{0,40}$|^v[0-9]{1,2}$/i.test(segment));
  return (safe ? mount : '/:resource') + path;
}

@injectable()
export class HttpMetricsMiddleware {
  constructor(
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService
  ) { }

  public middleware = (req: Request, res: Response, next: NextFunction) => {
    const start = process.hrtime.bigint();
    const reqSize = Number(req.headers['content-length']);
    this.metricsService.incrementActiveRequests('pending', req.method);

    onResponseLifecycleComplete(res, ({ reason, statusCode }) => {
      const end = process.hrtime.bigint();
      const routeLabel = routeTemplate(req);
      if (Number.isSafeInteger(reqSize) && reqSize >= 0) this.metricsService.recordRequestSize(routeLabel, req.method, reqSize);
      const durationInSeconds = Number(end - start) / 1e9;
      const finalStatusCode = reason === 'close' ? 499 : statusCode;

      this.metricsService.recordRequestDuration(
        durationInSeconds,
        routeLabel,
        req.method,
        finalStatusCode
      );

      // Response size (if available)
      const resSize = Number(res.getHeader('content-length'));
      if (Number.isSafeInteger(resSize) && resSize >= 0) this.metricsService.recordResponseSize(routeLabel, req.method, resSize);

      // Error counter
      if (finalStatusCode >= 400) {
        this.metricsService.incrementError(routeLabel, req.method, finalStatusCode);
      }

      // Decrement active requests
      this.metricsService.decrementActiveRequests('pending', req.method);
    });

    next();
  };
}
