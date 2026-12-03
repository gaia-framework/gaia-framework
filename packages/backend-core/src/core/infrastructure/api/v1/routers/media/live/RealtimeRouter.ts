import express from 'express';
import { inject, injectable } from 'inversify';
import { RealtimeController } from '../../../controllers/media/RealtimeController.js';
import type { AuthMiddleware } from '../../../middleware/AuthMiddleware.js';
import CoreTypes from '../../../../../di/types.js';

@injectable()
export class RealtimeRouter {
  public router = express.Router();

  constructor(
    @inject(CoreTypes.RealtimeController) private readonly realtimeController: RealtimeController,
    @inject(CoreTypes.AuthMiddleware) private readonly authMiddleware: AuthMiddleware,
  ) {
    this.initializeRoutes();
  }

  initializeRoutes() {
    this.router.get('/providers', (req, res) => this.realtimeController.getProviders(req, res));
    this.router.post(
      '/',
      this.authMiddleware.authenticate,
      express.text({ type: 'application/sdp' }),
      (req, res) => this.realtimeController.handleWebRtcOffer(req, res),
    );
    this.router.post('/sessions', this.authMiddleware.authenticate, (req, res) =>
      this.realtimeController.createSession(req, res),
    );
  }
}
