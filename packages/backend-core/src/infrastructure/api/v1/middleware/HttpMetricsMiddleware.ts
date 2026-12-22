import { injectable, inject } from 'inversify';
import { Request, Response, NextFunction } from 'express';
import type { ConfigService } from '@gaia-framework/config';
import { apiPathPrefix } from '../../../../config/apiPathPrefix.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { MetricsService } from '../../../../core/domain/ports/metrics/MetricsService.js';
import { onResponseLifecycleComplete } from '../../../../core/infrastructure/api/v1/middleware/responseLifecycle.js';
import { gaiaRouterMounts, maskIdentityMount } from '../gaiaRouterMounts.js';

@injectable()
export class HttpMetricsMiddleware {
  private readonly templates = new Map<string, string>();

  constructor(
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService,
    @inject(CoreTypes.ConfigService) config: Pick<ConfigService, 'getString'>,
  ) {
    const prefix = apiPathPrefix(config.getString('apiBasePath'));
    for (const mount of ['', ...Object.values(gaiaRouterMounts)]) {
      const template = prefix + mount;
      this.templates.set(template.toLowerCase(), template);
    }
  }

  // A matched leaf is a declaration. Only use resolved parent paths to look up declared mounts.
  public readonly routeTemplate = (req: Request): string => {
    const path: unknown = req.route?.path;
    if (typeof path !== 'string') return 'unmatched';
    if (!req.baseUrl) return path;
    const mount = this.templates.get(maskIdentityMount(req.baseUrl).toLowerCase());
    return (mount ?? '/:resource') + path;
  };

  public middleware = (req: Request, res: Response, next: NextFunction) => {
    const start = process.hrtime.bigint();
    const reqSize = Number(req.headers['content-length']);
    this.metricsService.incrementActiveRequests('pending', req.method);

    onResponseLifecycleComplete(res, ({ reason, statusCode }) => {
      const end = process.hrtime.bigint();
      const routeLabel = this.routeTemplate(req);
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
