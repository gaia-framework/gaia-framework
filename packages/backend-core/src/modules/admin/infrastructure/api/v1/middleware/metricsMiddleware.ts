import { Request, Response, NextFunction } from 'express';
import { inject } from 'inversify';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';
import { MetricsService } from '../../../../../../core/domain/ports/metrics/MetricsService.js';

export class MetricsMiddleware {
  private readonly trackedRoutes: Set<string>;

  constructor(
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService
  ) {
    this.trackedRoutes = new Set([
      '/api/v1/models',
      '/api/v1/images',
      '/v1/models',
      '/v1/images',
    ]);
  }

  public middleware = (req: Request, _: Response, next: NextFunction): void => {
    const route = req.route?.path || req.path;

    if (this.isTrackedRoute(route)) {
      const method = req.method;
      this.metricsService.incrementRouteRequest(route, method);
    }

    next();
  };

  private isTrackedRoute(route: string): boolean {
    return this.trackedRoutes.has(route);
  }
}
