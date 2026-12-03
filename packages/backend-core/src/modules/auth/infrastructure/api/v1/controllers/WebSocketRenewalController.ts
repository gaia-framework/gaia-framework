import { inject, injectable } from 'inversify';
import { WebSocketRenewalRequestSchema } from '../requests/WebSocketRenewalRequestSchema.js';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { WebSocketRenewalService } from '../../../../application/services/sessions/WebSocketRenewalService.js';
import AuthTypes from '../../../di/types.js';

@injectable()
export class WebSocketRenewalController {
  constructor(@inject(AuthTypes.WebSocketRenewalService) private readonly renewal: WebSocketRenewalService) {}

  renew(req: AuthenticatedRequest, res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
    // The feature flag gates new socket offers. Existing signed challenges remain
    // exchangeable during rollback; the grant service validates their authority.
    const input = WebSocketRenewalRequestSchema.safeParse(req.body);

    if (!input.success) {
      res.status(400).json({ error: 'Invalid renewal request' });

      return;
    }
    if (req.authType !== 'bearer' || !req.userId || !req.sessionId || !req.clientId || !req.accessExpiresAt
      || req.actorServiceUserId || req.user?.type !== 'user') {
      res.status(401).json({ error: 'Human session required' });

      return;
    }
    try {
      res.json(this.renewal.issue(input.data.challenge, {
        userId: req.userId,
        sessionId: req.sessionId,
        clientId: req.clientId,
        sessionVersion: req.user.authSessionVersion ?? 0,
        expiresAt: req.accessExpiresAt.getTime()
      }));
    } catch {
      res.status(409).json({ error: 'Socket renewal could not be issued', code: 'socket_renewal_rejected' });
    }
  }
}
