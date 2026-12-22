import type { Request, Response, RequestHandler, Router } from 'express';
import { ZodError } from 'zod';
import type { AuthenticatedRequest } from '../../../../shared/types/authTypes.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { DeskService } from '../../application/services/desk/DeskService.js';
import { deskDraftCheck, deskId, deskPrepare, deskSearch, deskDecision, deskMessageLink } from './requests/DeskSchemas.js';

export class DeskController {
  constructor(private readonly desk: DeskService) {}

  mount(router: Router, authenticate: RequestHandler, limit: RequestHandler, decide: RequestHandler = limit) {
    const handle = (work: (owner: string, req: Request, res: Response) => Promise<unknown>): RequestHandler =>
      async (req, res) => {
        res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
        try {
          const owner = (req as AuthenticatedRequest).userId;
          if (!owner) throw new AppError(401, 'Unauthorized.');
          await work(owner, req, res);
        } catch (error) {
          if (error instanceof ZodError) res.status(400).json({ error: 'Check the selected action and fields.' });
          else if (error instanceof AppError) res.status(error.statusCode).json({ error: error.message, code: error.code });
          else res.status(500).json({ error: 'Could not complete this request. Refresh to check its status.' });
        }
      };

    router.get('/desk', authenticate, handle(async (owner, _, res) => res.json(await this.desk.list(owner))));
    router.post('/desk/search', authenticate, limit, handle(async (owner, req, res) =>
      res.json(await this.desk.search(owner, deskSearch.parse(req.body)))));
    router.post('/desk/message-link', authenticate, limit, handle(async (owner, req, res) =>
      res.json(await this.desk.messageLink(owner, deskMessageLink.parse(req.body)))));
    router.post('/desk/prepare', authenticate, limit, handle(async (owner, req, res) => {
      const { expectedOwnerId, ...input } = deskPrepare.parse(req.body);
      if (expectedOwnerId !== undefined && expectedOwnerId !== owner)
        throw new AppError(409, 'Your sign-in changed. Open Personal desk again.', { code: 'desk_owner_changed' });

      return res.json(await this.desk.prepare(owner, input));
    }));
    router.get('/desk/items/:id', authenticate, handle(async (owner, req, res) =>
      res.json(await this.desk.get(owner, deskId.parse(req.params.id)))));
    router.post('/desk/items/:id/check-draft', authenticate, limit, handle(async (owner, req, res) => {
      deskDraftCheck.parse(req.body);
      res.json(await this.desk.checkDraft(owner, deskId.parse(req.params.id)));
    }));
    router.post('/desk/items/:id/decision', authenticate, decide, handle(async (owner, req, res) =>
      res.json(await this.desk.decide(owner, deskId.parse(req.params.id), deskDecision.parse(req.body)))));
    router.get('/desk/items/:id/download', authenticate, limit, handle(async (owner, req, res) => {
      const { bytes, mimeType, name } = await this.desk.download(owner, deskId.parse(req.params.id));
      res.set('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(name));

      return res.type(mimeType).send(bytes);
    }));
  }
}
