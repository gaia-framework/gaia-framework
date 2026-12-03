import { NextFunction, Response } from "express";
import type { BotApiKeyCapability } from '../../../../../modules/auth/domain/models/ApiKey.js';

export interface AuthMiddleware {
  authenticate(req: any, res: Response, next: NextFunction): Promise<any>;
  authenticateHumanSession(req: any, res: Response, next: NextFunction): Promise<any>;
  authenticateAllowUnavailable(req: any, res: Response, next: NextFunction): Promise<any>;
  authenticateMsEntra(req: any, res: Response, next: NextFunction): Promise<any>;
  authenticateScopedApiKey(requiredCapabilities: readonly BotApiKeyCapability[]): (req: any, res: Response, next: NextFunction) => Promise<any>;
  authenticateSessionOrScopedApiKey(requiredCapabilities: readonly BotApiKeyCapability[]): (req: any, res: Response, next: NextFunction) => Promise<any>;
}
