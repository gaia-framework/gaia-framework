import { briefingRequest, followRequest } from '../../application/mail/FollowContract.js';
import { nextRequest, compareRequest } from '../../application/continuity/PlanningContract.js';
import { destination } from '../../application/Selection.js';
import express from 'express';
import { z } from 'zod';
import type { AuthenticatedRequest } from '../../../../shared/types/authTypes.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { InsightService } from '../../application/InsightService.js';
import * as inputs from '../../application/Inputs.js';
import { command } from '../../application/continuity/Contract.js';
import { reaction } from '../../application/reliability/Contract.js';

function owner(req: AuthenticatedRequest) {
  if (!req.userId) throw new AppError(401, 'Unauthorized');
  if (req.authType === 'apiKey' || req.actorServiceUserId || req.actorApiKeyId)
    throw new AppError(403, 'Sign in as the owner to manage Insights.');
  return req.userId;
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    if (parsed.error.issues.some((issue) => issue.path[0] === 'timeZone'))
      throw new AppError(400, 'Choose a supported time zone such as America/New_York or UTC.');
    throw new AppError(400, 'Check the Insights request fields.');
  }
  return parsed.data;
}
const id = (req: express.Request) => parse(z.uuid(), req.params.id);
export class InsightsRouter {
  readonly router = express.Router();
  constructor(service: InsightService) {
    this.router.use((_req, res, next) => {
      res.set('Cache-Control', 'private, no-store');
      next();
    });
    this.router.get('/mail-briefings', async (req, res) => {
      res.json(await service.mailBriefings.list(owner(req)));
    });
    this.router.post('/mail-briefings', async (req, res) => {
      res.json(await service.mailBriefings.create(owner(req), parse(briefingRequest, req.body)));
    });
    this.router.delete('/mail-briefings/items/:id', async (req, res) => {
      res.json(await service.mailBriefings.cancel(owner(req), id(req)));
    });
    this.router.get('/mail-follow-ups', async (req, res) => {
      res.json(await service.mailFollowUps.list(owner(req)));
    });
    this.router.post('/mail-follow-ups', async (req, res) => {
      res.json(await service.mailFollowUps.create(owner(req), parse(followRequest, req.body)));
    });
    this.router.delete('/mail-follow-ups/items/:id', async (req, res) => {
      res.json(await service.mailFollowUps.cancel(owner(req), id(req)));
    });
    this.router.get('/status', async (req, res) => {
      res.json(await service.status(owner(req)));
    });
    this.router.post('/planning/next', async (req, res) => {
      const userId = owner(req);
      const request = parse(nextRequest, req.body);
      res.json(await service.continuity.planning(userId, destination(request), request));
    });
    this.router.post('/planning/scenario', async (req, res) => {
      const userId = owner(req);
      const request = parse(compareRequest, req.body);
      res.json(await service.continuity.planning(userId, destination(request), request));
    });
    this.router.get('/continuity', async (req, res) => {
      res.json(await service.continuity.read(owner(req), parse(inputs.scope, req.query)));
    });
    this.router.post('/continuity', async (req, res) => {
      res.json(await service.continuity.update(owner(req), parse(command, req.body)));
    });
    this.router.get('/catch-up', async (req, res) => {
      res.json(await service.review.catchUp(owner(req), parse(inputs.scope, req.query)));
    });
    this.router.post('/catch-up/acknowledge', async (req, res) => {
      res.json(await service.review.acknowledge(owner(req), parse(inputs.acknowledge, req.body)));
    });
    this.router.post('/quiet', async (req, res) => {
      res.json(await service.review.quiet(owner(req), parse(inputs.quietRequest, req.body ?? {})));
    });
    this.router.get('/diagnostics', async (req, res) => {
      res.json(await service.operations.diagnostics(owner(req)));
    });
    this.router.post('/history/preview', async (req, res) => {
      res.json(await service.operations.preview(owner(req), parse(inputs.historyPreview, req.body)));
    });
    this.router.post('/history/import', async (req, res) => {
      res.json(await service.operations.confirm(owner(req), parse(inputs.historyImport, req.body)));
    });
    this.router.get('/preferences', async (req, res) => {
      res.json(await service.settings(owner(req)));
    });
    this.router.patch('/preferences', async (req, res) => {
      res.json(await service.save(owner(req), parse(inputs.update, req.body)));
    });
    this.router.get('/sources', async (req, res) => {
      const userId = owner(req);
      const filter = parse(inputs.sourceFilter, req.query);
      res.json(await service.catalog(userId, filter.destinationsOnly === 'true'));
    });
    this.router.get('/', async (req, res) => {
      res.json(await service.list(owner(req), parse(inputs.page, req.query)));
    });
    this.router.get('/briefing', async (req, res) => {
      res.json(await service.list(owner(req), parse(inputs.page, req.query), true));
    });
    this.router.post('/refresh', async (req, res) => {
      res.json(await service.refresh(owner(req), parse(inputs.scope, req.body ?? {})));
    });
    this.router.post('/voice', async (req, res) => {
      res.json(await service.voice(owner(req), parse(inputs.voice, req.body)));
    });
    this.router.delete('/history', async (req, res) => {
      res.json(await service.clear(owner(req)));
    });
    this.router.get('/:id', async (req, res) => {
      res.json(await service.get(owner(req), id(req)));
    });
    this.router.get('/:id/evidence', async (req, res) => {
      res.json({ evidence: (await service.get(owner(req), id(req))).evidence });
    });
    this.router.post('/:id/response', async (req, res) => {
      res.json(await service.response(owner(req), id(req), parse(reaction, req.body)));
    });
    this.router.post('/:id/feedback', async (req, res) => {
      res.json(await service.feedback(owner(req), id(req), parse(inputs.feedback, req.body)));
    });
    this.router.post('/:id/actions/preview', async (req, res) => {
      res.json(await service.preview(owner(req), id(req), parse(inputs.preview, req.body)));
    });
    this.router.post('/:id/actions', async (req, res) => {
      res.json(await service.confirm(owner(req), id(req), parse(inputs.confirm, req.body)));
    });
  }
}
