import { ContinuityService } from '../../application/continuity/ContinuityService.js';
import * as continuity from '../../application/continuity/Contract.js';
import express from 'express';
import { z } from 'zod';
import type { AuthenticatedRequest } from '../../../../shared/types/authTypes.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { AuthMiddleware } from '../../../../core/infrastructure/api/v1/middleware/AuthMiddleware.js';
import type { Activity } from '../../../activity/application/Activity.js';
import type { DelegationService } from '../../application/DelegationService.js';
import {
  ContextService,
  selectContext,
  resolveContext,
  clearContext,
} from '../../application/ContextService.js';
import * as input from '../../application/Input.js';

function owner(req: AuthenticatedRequest) {
  if (!req.userId) throw new AppError(401, 'Unauthorized');
  if (req.authType === 'apiKey' || req.actorServiceUserId || req.actorApiKeyId)
    throw new AppError(403, 'Sign in as the owner to access Activity.');
  return req.userId;
}
function parse<T>(schema: z.ZodType<T>, raw: unknown) {
  const result = schema.safeParse(raw);
  if (!result.success) throw new AppError(400, 'Check the Activity request fields.');
  return result.data;
}
export class DelegationRouter {
  readonly router = express.Router();
  constructor(
    service: DelegationService,
    activity: Activity,
    auth: AuthMiddleware,
    context: ContextService,
    desk: ContinuityService,
  ) {
    this.router.use(
      ['/delegations', '/activity', '/context/handoffs', '/context/selections'],
      auth.authenticate,
      (req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        owner(req);
        next();
      },
    );
    this.router.get('/delegations/appointments', async (req, res) => {
      res.json(await service.appointments(owner(req)));
    });
    this.router.get('/delegations/capabilities', async (req, res) => {
      res.json(await service.settings(owner(req)));
    });
    this.router.post('/delegations/policy', async (req, res) => {
      res.json(await service.policy(owner(req), parse(input.policy, req.body)));
    });
    this.router.get('/activity', async (req, res) => {
      res.json(await activity.page(owner(req), parse(input.page, req.query)));
    });
    this.router.post('/delegations/advice', async (req, res) => {
      res.json(await desk.advice(owner(req), parse(continuity.adviceRequest, req.body)));
    });
    this.router.get('/activity/continuity', async (req, res) => {
      res.json(await desk.read(owner(req), parse(continuity.scope, req.query)));
    });
    this.router.post('/activity/continuity', async (req, res) => {
      res.json(await desk.update(owner(req), parse(continuity.change, req.body)));
    });
    this.router.get('/activity/summary', async (req, res) => {
      res.json(await activity.summary(owner(req)));
    });
    this.router.post('/delegations/proposals', async (req, res) => {
      res.json(await service.propose(owner(req), parse(input.proposal, req.body)));
    });
    this.router.post('/delegations', async (req, res) => {
      const start = parse(input.accept, req.body);
      res.json(await service.change(owner(req), start.proposalId, { ...start, command: 'start' }));
    });
    this.router.get('/delegations/:id', async (req, res) => {
      res.json(await service.get(owner(req), parse(z.uuid(), req.params.id)));
    });
    this.router.post('/delegations/:id/commands', async (req, res) => {
      res.json(
        await service.change(owner(req), parse(z.uuid(), req.params.id), parse(input.command, req.body)),
      );
    });
    this.router.post('/context/selections', async (req: AuthenticatedRequest, res) => {
      res.json(await context.select(owner(req), req.sessionId, parse(selectContext, req.body)));
    });
    this.router.post('/context/selections/resolve', async (req: AuthenticatedRequest, res) => {
      res.json(await context.resolve(owner(req), req.sessionId, parse(resolveContext, req.body)));
    });
    this.router.post('/context/selections/clear', async (req: AuthenticatedRequest, res) => {
      res.json(await context.clear(owner(req), req.sessionId, parse(clearContext, req.body)));
    });
    this.router.post('/context/handoffs', async (req, res) => {
      res.json(await service.share(owner(req), parse(input.handoff, req.body).assignmentId));
    });
    this.router.post('/context/handoffs/claim', async (req, res) => {
      res.json(await service.claim(owner(req), parse(input.claim, req.body).code));
    });
    this.router.post('/context/handoffs/revoke', async (req, res) => {
      res.json(await service.revoke(owner(req), parse(input.claim, req.body).code));
    });
  }
}
