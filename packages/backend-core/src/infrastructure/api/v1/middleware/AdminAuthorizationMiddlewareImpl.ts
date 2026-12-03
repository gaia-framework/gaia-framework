import { injectable } from "inversify";
import type { NextFunction, Request, Response } from "express";
import type { AuthorizationMiddleware } from "../../../../shared/http/HttpMiddleware.js";
import type { AuthenticatedRequest } from "../../../../shared/types/authTypes.js";

@injectable()
export class AdminAuthorizationMiddlewareImpl implements AuthorizationMiddleware {
  authorize = (request: Request, response: Response, next: NextFunction): void => {
    const user = (request as AuthenticatedRequest).user;
    if (!user || (user.role !== "admin" && user.role !== "owner")) {
      response.status(403).json({ error: "Forbidden" });
      return;
    }
    next();
  };
}
