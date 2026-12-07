import express from 'express';
import { z } from 'zod';
import { inject, injectable } from 'inversify';
import type { AuthenticatedRequest } from '../../../../shared/types/authTypes.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { WatcherManagement } from '../../application/WatcherManagement.js';
import { CreateWatcherHttpSchema, parseWatcherRequest, WatcherUpdateSchema } from '../../application/WatcherRequest.js';

const checkIdentifiers = z.object({
  id: z.uuid().toLowerCase(),
  checkId: z.uuid().toLowerCase(),
});

function owner(req: AuthenticatedRequest): string {
  if (!req.userId) throw new AppError(401, 'Unauthorized');

  return req.userId;
}

@injectable()
export class WatchersRouter {
  readonly router = express.Router();

  constructor(@inject(Symbol.for('WatcherManagementService')) private readonly watchers: WatcherManagement) {
    this.router.get('/', async (req, res) => {
      res.json({ watchers: await this.watchers.list(owner(req)) });
    });

    this.router.post('/', async (req, res) => {
      const { conversationId, ...input } = parseWatcherRequest(CreateWatcherHttpSchema, req.body);
      const watcher = await this.watchers.create(owner(req), input, conversationId);

      res.status(201).json({ watcher });
    });

    this.router.get('/:id', async (req, res) => {
      res.json({ watcher: await this.watchers.get(owner(req), req.params.id) });
    });

    this.router.patch('/:id', async (req, res) => {
      const changes = parseWatcherRequest(WatcherUpdateSchema, req.body);
      const watcher = await this.watchers.update(owner(req), req.params.id, changes);

      res.json({ watcher });
    });

    this.router.post('/:id/pause', async (req, res) => {
      res.json({ watcher: await this.watchers.pause(owner(req), req.params.id) });
    });

    this.router.post('/:id/resume', async (req, res) => {
      res.json({ watcher: await this.watchers.resume(owner(req), req.params.id) });
    });

    this.router.get('/:id/checks', async (req, res) => {
      res.json({ checks: await this.watchers.history(owner(req), req.params.id) });
    });

    this.router.get('/:id/checks/:checkId', async (req, res) => {
      const userId = owner(req);
      const ids = checkIdentifiers.safeParse(req.params);
      if (!ids.success) throw new AppError(404, 'Watcher check not found');

      const check = await this.watchers.getCheck(userId, ids.data.id, ids.data.checkId);
      res.json({ check });
    });

    this.router.delete('/:id', async (req, res) => {
      await this.watchers.remove(owner(req), req.params.id);

      res.sendStatus(204);
    });
  }
}
