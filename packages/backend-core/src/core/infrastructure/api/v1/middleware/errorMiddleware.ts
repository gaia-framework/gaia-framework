import { NextFunction, Request, Response } from 'express';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';

const bodyParserRejections = {
  'entity.parse.failed': { status: 400, message: 'Invalid request body' },
  'entity.too.large': { status: 413, message: 'Request body is too large' },
  'parameters.too.many': { status: 413, message: 'Too many request parameters' },
  'querystring.parse.rangeError': { status: 400, message: 'Invalid request parameters' },
  'encoding.unsupported': { status: 415, message: 'Unsupported request encoding' },
  'charset.unsupported': { status: 415, message: 'Unsupported request charset' },
} as const;

function getBodyParserRejection(error: unknown) {
  if (!(error instanceof Error)) return undefined;

  const type: unknown = Reflect.get(error, 'type');
  if (typeof type !== 'string' || !Object.hasOwn(bodyParserRejections, type)) return undefined;

  const rejection = bodyParserRejections[type as keyof typeof bodyParserRejections];
  return Reflect.get(error, 'status') === rejection.status ? { ...rejection, type } : undefined;
}

export function createErrorHandler(logger: LoggerService) {
  return function errorHandler(err: any, _: Request, res: Response, _next: NextFunction) {
    const parserRejection = getBodyParserRejection(err);
    if (parserRejection) {
      logger.warn(`Request body rejected: ${parserRejection.type}`);
      res.status(parserRejection.status).json({ error: parserRejection.message });
      return;
    }

    if (err instanceof AppError) {
      const payload = JSON.stringify({
        name: err.name,
        message: err.message,
        statusCode: err.statusCode,
        code: err.code,
        details: err.details,
      });

      if (err.statusCode >= 500) {
        logger.error(`Error processing request: ${payload}`);
      } else {
        logger.warn(`Request rejected: ${payload}`);
      }

      if (err.statusCode >= 500 && !err.expose) {
        res.status(500).json({ error: 'Internal Server Error' });
      } else {
        res.status(err.statusCode).json(err.toJSON());
      }
    } else {
      logger.error(`Error processing request: ${JSON.stringify({
        name: err.name,
        message: err.message,
        stack: err.stack,
        ...err,
      })}`);
      res.status(500).json({ error: 'Internal Server Error' });
    }
  };
}
