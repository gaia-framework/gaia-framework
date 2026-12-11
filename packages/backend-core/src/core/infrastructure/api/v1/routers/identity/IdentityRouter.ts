import { Router, type Request, type Response, type NextFunction } from 'express';
import { inject, injectable } from 'inversify';
import { z } from 'zod';
import { AdaptiveIdentityService } from '../../../../../application/services/identity/AdaptiveIdentityService.js';
import type { IdentityOwner } from '../../../../../domain/models/identity/AdaptiveIdentity.js';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { modeChange, journalQuery, journalEdit, destination } from './IdentitySchemas.js';

type Handler = (owner: IdentityOwner, req: Request, res: Response) => Promise<unknown>;

function authorized(handler: Handler) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.userId) throw new AppError(401, 'Authentication required.');
      if (
        req.actorServiceUserId ||
        (req.principalClass && !['end_user', 'admin_user'].includes(req.principalClass))
      )
        throw new AppError(403, 'An owner account is required.');
      const assistantId =
        req.params.assistantId === undefined ? null : z.string().min(1).parse(req.params.assistantId);
      await handler({ userId: req.userId, assistantId }, req, res);
    } catch (error) {
      if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid identity request.' });
      next(error);
    }
  };
}

@injectable()
export class IdentityRouter {
  readonly router = Router({ mergeParams: true });

  constructor(@inject(AdaptiveIdentityService) service: AdaptiveIdentityService) {
    const repository = service.repository;
    this.router.get(
      '/',
      authorized(async (owner, _req, res) => res.json(await service.settings(owner))),
    );
    this.router.put(
      '/',
      authorized(async (owner, req, res) => {
        const change = modeChange.parse(req.body);
        return res.json(await service.setMode(owner, change.mode, change.revision));
      }),
    );
    this.router.get(
      '/profile',
      authorized(async (owner, req, res) => {
        const project = z.uuid().optional().parse(req.query.projectId);
        return res.json({ entries: await service.profile(owner, project) });
      }),
    );
    this.router.get(
      '/changes',
      authorized(async (owner, req, res) =>
        res.json(
          await service.changes(
            owner,
            z.uuid().optional().parse(req.query.projectId),
            z.string().max(80).optional().parse(req.query.cursor),
          ),
        ),
      ),
    );

    this.router.get(
      '/journal',
      authorized(async (owner, req, res) => {
        const { projectId, ...filter } = journalQuery.parse(req.query);
        return res.json(
          await repository.journal(owner, {
            ...filter,
            projectId: projectId === 'personal' ? null : projectId,
          }),
        );
      }),
    );
    this.router.get(
      '/journal/impact',
      authorized(async (owner, _req, res) => res.json(await repository.impact(owner))),
    );
    this.router.get(
      '/journal/:id/impact',
      authorized(async (owner, req, res) =>
        res.json(await repository.impact(owner, z.uuid().parse(req.params.id))),
      ),
    );
    this.router.delete(
      '/journal',
      authorized(async (owner, _req, res) => {
        await repository.reset(owner);
        return res.sendStatus(204);
      }),
    );
    this.router.get(
      '/journal/:id',
      authorized(async (owner, req, res) =>
        res.json(await repository.details(owner, z.uuid().parse(req.params.id))),
      ),
    );
    this.router.get(
      '/journal/:id/revisions',
      authorized(async (owner, req, res) =>
        res.json({ entries: await repository.revisions(owner, z.uuid().parse(req.params.id)) }),
      ),
    );
    this.router.patch(
      '/journal/:id',
      authorized(async (owner, req, res) =>
        res.json(await repository.edit(owner, z.uuid().parse(req.params.id), journalEdit.parse(req.body))),
      ),
    );
    this.router.delete(
      '/journal/:id',
      authorized(async (owner, req, res) => {
        await repository.forget(
          owner,
          z.uuid().parse(req.params.id),
          z.coerce.number().int().positive().parse(req.query.revision),
        );
        return res.sendStatus(204);
      }),
    );
    this.router.post(
      '/reflect',
      authorized(async (owner, req, res) => {
        const { projectId } = destination.parse(req.body);
        const settings = await service.settings(owner);
        if (!settings.learningAvailable || settings.mode !== 'learn')
          throw new AppError(409, 'Reflection is paused.');
        return res.status(202).json({ queued: await repository.prioritize(owner, projectId) });
      }),
    );
  }
}

@injectable()
export class NamedIdentityRouter {
  readonly router = Router({ mergeParams: true });

  constructor(
    @inject(IdentityRouter) identityRouter: IdentityRouter,
    @inject(AdaptiveIdentityService) service: AdaptiveIdentityService,
  ) {
    this.router.use('/', identityRouter.router);
    this.router.post(
      '/journal/:id/share',
      authorized(async (owner, req, res) => {
        const id = z.uuid().parse(req.params.id);
        const { revision } = modeChange.pick({ revision: true }).parse(req.body);
        return res.json(await service.repository.share(owner, id, revision));
      }),
    );
  }
}
