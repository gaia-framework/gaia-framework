import { Request, Response, NextFunction } from 'express';

import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { onResponseLifecycleComplete } from './responseLifecycle.js';
import { sanitizeRequestPathForObservability } from '../../../../../shared/http/sanitizeRequestPathForObservability.js';

export const loggerMiddleware = (logger: LoggerService) => {
  return (req: Request, res: Response, next: NextFunction) => {
    const { method, ip } = req;
    const path = sanitizeRequestPathForObservability(req.path);
    const start = Date.now();

    logger.info(`Incoming request: ${method} ${path} from ${ip}`);

    onResponseLifecycleComplete(res, ({ reason, statusCode }) => {
      const duration = Date.now() - start;

      if (reason === 'finish') {
        logger.info(`Request completed: ${method} ${path} ${statusCode} ${duration}ms for ${ip}`);
        return;
      }

      logger.warn(`Request closed before completion: ${method} ${path} ${statusCode} ${duration}ms for ${ip}`);
    });

    next();
  };
};

export default loggerMiddleware;
