import { workspaceAccount, workspaceAccounts } from './WorkspaceAccountResponse.js';
import { inject, injectable, optional } from 'inversify';
import type { Request, Response, RequestHandler, Router } from 'express';
import { z } from 'zod';
import { IntegrationTypes } from '../di/types.js';
import { GoogleIntegrationAppService } from '../../application/services/google/GoogleIntegrationAppService.js';
import { GoogleWorkspaceOperations } from '../../application/services/google/GoogleWorkspaceOperations.js';
import type { AuthenticatedRequest } from '../../../../shared/types/authTypes.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { GoogleCalendarService } from '../../application/services/google/calendar/GoogleCalendarService.js';

import {
  googleCapabilitiesUpdateSchema,
  googleOAuthStartSchema,
  googleServiceSchema,
  integrationAccountIdSchema,
  integrationDefaultSchema,
  preferredCalendarSchema,
  workspaceOAuthCallbackSchema,
} from './requests/WorkspaceIntegrationRequestSchemas.js';

@injectable()
export class GoogleIntegrationsController {
  constructor(
    @inject(IntegrationTypes.GoogleIntegrationAppService) private readonly service: GoogleIntegrationAppService,
    @inject(IntegrationTypes.GoogleWorkspaceOperations) private readonly operations: GoogleWorkspaceOperations,
    @inject(IntegrationTypes.GoogleCalendarService) @optional() private readonly calendar?: GoogleCalendarService,
  ) {}

  mount(
    router: Router,
    authenticate: RequestHandler,
    mutationLimiter: RequestHandler,
    callbackLimiter: RequestHandler
  ): void {
    const authenticated = (handler: (userId: string, req: Request, res: Response) => Promise<unknown>): RequestHandler =>
      (req, res) => this.handle(res, async () => {
        const userId = (req as AuthenticatedRequest).userId;
        if (!userId) throw new AppError(401, 'Unauthorized.', { code: 'unauthorized' });

        return handler(userId, req, res);
      });
    router.post('/google/oauth/start', authenticate, mutationLimiter, authenticated(async (userId, req, res) => {
      const input = googleOAuthStartSchema.parse(req.body);

      return res.json(await this.service.startOAuth(userId, input.capabilities, input.redirectUri, input.providerAccountId));
    }));
    router.get('/google/oauth/transactions/:txnId', authenticate, authenticated(async (userId, req, res) =>
      res.json(await this.service.transaction(userId, parameter(req.params.txnId)))));
    router.get(
      '/google/accounts',
      authenticate,
      authenticated(async (userId, _req, res) => res.json(workspaceAccounts(await this.service.listAccounts(userId))))
    );
    router.patch('/google/accounts/:id', authenticate, mutationLimiter, authenticated(async (userId, req, res) => {
      const input = googleCapabilitiesUpdateSchema.parse(req.body);

      const result = await this.service.setCapabilities(
        userId, parameter(req.params.id), input.enabledCapabilities,
        ...(input.capabilityVersion ? [input.capabilityVersion] as const : []),
      );

      return res.json({ ...result, account: workspaceAccount(result.account) });
    }));
    router.put('/google/defaults/:service', authenticate, mutationLimiter, authenticated(async (userId, req, res) => {
      const service = googleServiceSchema.parse(req.params.service);
      const input = integrationDefaultSchema.parse(req.body);

      await this.service.setDefault(userId, service, input.providerAccountId);

      return res.json({ success: true });
    }));
    router.delete('/google/accounts/:id', authenticate, mutationLimiter, authenticated(async (userId, req, res) => {
      await this.service.disconnect(userId, parameter(req.params.id));

      return res.json({ success: true });
    }));
    router.get('/google/accounts/:id/calendars', authenticate, authenticated(async (userId, req, res) => {
      if (!this.calendar) throw new AppError(404, 'Calendar integration unavailable.');

      return res.json(await this.calendar.listForSettings(userId, parameter(req.params.id), req.query.pageToken));
    }));
    router.put('/google/accounts/:id/default-calendar', authenticate, mutationLimiter, authenticated(async (
      userId,
      req,
      res
    ) => {
      if (!this.calendar) throw new AppError(404, 'Calendar integration unavailable.');

      const { calendarId } = preferredCalendarSchema.parse(req.body);

      await this.calendar.setPreferredCalendar(userId, parameter(req.params.id), calendarId);

      return res.json({ calendarId });
    }));
    router.get('/google/downloads/:id', authenticate, authenticated(async (userId, req, res) => {
      const { reference, bytes } = await this.operations.download(userId, parameter(req.params.id));

      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.append('Access-Control-Expose-Headers', 'Content-Disposition');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(reference.name.replace(/[\r\n]/g, ''))}`
      );

      return res.send(bytes);
    }));
    router.get('/google/oauth/callback', callbackLimiter, (req, res) => this.handle(res, async () => {
      const query = workspaceOAuthCallbackSchema.parse(req.query);

      return res.redirect(await this.service.callback(query.state, query.code, query.error));
    }));
  }

  private async handle(res: Response, action: () => Promise<unknown>): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');

    try {
      await action();
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: 'Invalid Google integration request.', code: 'google_invalid_arguments' });

        return;
      }

      if (error instanceof AppError) {
        res.status(error.statusCode).json({ error: error.message, code: error.code });

        return;
      }

      res.status(500).json({ error: 'Google integration request failed.', code: 'google_internal_error' });
    }
  }
}

function parameter(value: unknown): string {
  return integrationAccountIdSchema.parse(value);
}
