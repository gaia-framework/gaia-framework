import express, { NextFunction, Request, Response, Router } from "express";
import { inject, injectable } from "inversify";
import { SessionsController } from "../../controllers/conversations/SessionsController.js";
import CoreTypes from "../../../../di/types.js";
import { AuthMiddleware } from "../../middleware/AuthMiddleware.js";

@injectable()
export class SessionsRouter {
  public router: Router;
  
  constructor(
    @inject(CoreTypes.SessionsController) private readonly sessionController: SessionsController,
    @inject(CoreTypes.AuthMiddleware) private readonly authMiddleware: AuthMiddleware,
  ) {
    this.router = express.Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.post('/local-agent', this.authenticateLocalAgentSessionAccess, async (req, res) => this.sessionController.createLocalAgentSession(req, res));
    this.router.get('/local-agent', this.authMiddleware.authenticate, async (req, res) => this.sessionController.listLocalAgentSessions(req, res));
    this.router.get('/local-agent/:sessionId', this.authMiddleware.authenticate, async (req, res) => this.sessionController.getLocalAgentSession(req, res));
    this.router.post('/local-agent/:sessionId/disconnect', this.authMiddleware.authenticate, async (req, res) => this.sessionController.disconnectLocalAgentSession(req, res));
    this.router.delete('/local-agent/:sessionId', this.authMiddleware.authenticate, async (req, res) => this.sessionController.deleteLocalAgentSession(req, res));
    this.router.post('/local-agent/verify', this.authenticateLocalAgentSessionAccess, async (req, res) => this.sessionController.verifyLocalAgentSession(req, res));
  }

  private readonly authenticateLocalAgentSessionAccess = (req: Request, res: Response, next: NextFunction) => {
    const authorization = req.headers.authorization;
    if (authorization?.startsWith("Bearer ") && authorization.slice("Bearer ".length).trim().startsWith("gdk_")) {
      next();
      return;
    }

    return this.authMiddleware.authenticate(req, res, next);
  }
}
