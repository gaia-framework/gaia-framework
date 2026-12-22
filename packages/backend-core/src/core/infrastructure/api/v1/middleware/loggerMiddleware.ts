import { Request, Response, NextFunction } from 'express';

import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { onResponseLifecycleComplete } from './responseLifecycle.js';

export const loggerMiddleware = (logger: LoggerService, routeTemplate: (req: Request) => string) => {
  return (req: Request, res: Response, next: NextFunction) => {
    const { method } = req;
    const start = Date.now();

    logger.info(`Incoming request: ${method}`);

    onResponseLifecycleComplete(res, ({ reason, statusCode }) => {
      const duration = Date.now() - start;
      const path = routeTemplate(req);

      if (reason === 'finish') {
        logger.info(`Request completed: ${method} ${path} ${statusCode} ${duration}ms`);
        return;
      }

      logger.warn(`Request closed before completion: ${method} ${path} ${statusCode} ${duration}ms`);
    });

    next();
  };
};

export default loggerMiddleware;
