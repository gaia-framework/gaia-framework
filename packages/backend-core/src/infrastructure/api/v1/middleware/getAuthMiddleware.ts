import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { AuthMiddleware } from '../../../../core/infrastructure/api/v1/middleware/AuthMiddleware.js';
import { NextFunction, Request, RequestHandler, Response } from 'express';
import { getActiveContainer } from '../../../runtime/runtimeContext.js';

function getAuthMiddleware(): AuthMiddleware {
  return getActiveContainer().get(CoreTypes.AuthMiddleware);
}

function getAuthHandler(): RequestHandler {
  return getAuthMiddleware().authenticate;
}

export const authMiddleware = (): RequestHandler => {
  return (req: Request, res: Response, next: NextFunction) => {
    return getAuthHandler()(req, res, next);
  };
};