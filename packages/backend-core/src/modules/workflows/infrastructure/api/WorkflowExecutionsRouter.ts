import express, { type Request, type Response } from 'express';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { WorkflowService } from '../../application/WorkflowService.js';
import * as requests from './requests/WorkflowRequests.js';
import { idempotencyKey, integer, owner, translateWorkflowError } from './WorkflowHttp.js';

export class WorkflowExecutionsRouter {
  readonly router = express.Router();

  constructor(private readonly workflows: WorkflowService) {
    this.router.get('/', async (req, res) => {
      const page = await workflows.executionPage(owner(req), requests.parse(requests.executionsQuery, req.query));
      res.json({ executions: page.items, nextCursor: page.nextCursor });
    });
    this.router.get('/:id', async (req, res) => {
      res.json({ execution: await workflows.execution(owner(req), req.params.id) });
    });
    this.router.get('/:id/steps', async (req, res) => {
      res.json({ steps: await workflows.steps(owner(req), req.params.id) });
    });
    this.router.get('/:id/events', async (req, res) => {
      await this.history(req, res);
    });
    this.router.post('/:id/reruns', async (req, res) => {
      requests.parse(requests.emptyCommand, req.body ?? {});
      const execution = await workflows.rerun(owner(req), req.params.id, idempotencyKey(req));
      res
        .status(201)
        .location(req.baseUrl + '/' + execution.id)
        .json({ execution });
    });
    this.router.post('/:id/cancellations', async (req, res) => {
      const userId = owner(req);
      const command = await workflows.cancel(userId, req.params.id, idempotencyKey(req));
      const execution = await workflows.execution(userId, req.params.id);
      res.status(202).json({ command, execution });
    });
    this.router.post('/:id/signals', async (req, res) => {
      const signal = requests.parse(requests.decision, req.body);
      const userId = owner(req);
      const command = await workflows.signal(userId, req.params.id, signal, idempotencyKey(req));
      const execution = await workflows.execution(userId, req.params.id);
      res.status(202).json({ command, execution });
    });
    this.router.post('/:id/resolutions', async (req, res) => {
      const input = requests.parse(requests.resolution, req.body);
      const userId = owner(req);
      const command = await workflows.resolve(userId, req.params.id, input, idempotencyKey(req));
      const execution = await workflows.execution(userId, req.params.id);
      res.status(202).json({ command, execution });
    });
    this.router.use(translateWorkflowError);
  }

  private async history(req: Request, res: Response): Promise<void> {
    const userId = owner(req);
    const id = String(req.params.id);
    let after = integer(req.get('Last-Event-ID') ?? req.query.after ?? '0', 0);
    const limit = integer(req.query.limit ?? '100', 1, 250);
    const execution = await this.workflows.execution(userId, id);
    const page = await this.workflows.events(userId, id, after, limit);

    if (!req.get('Accept')?.includes('text/event-stream')) {
      res.json({ events: page, nextCursor: page.at(-1)?.sequence ?? after, highWater: execution.sequence });
      return;
    }

    const disconnect = new AbortController();
    res.on('close', () => disconnect.abort());
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    let events = page;
    try {
      while (!disconnect.signal.aborted) {
        for (const event of events) {
          after = event.sequence;
          const accepted = res.write('id: ' + after + '\nevent: workflow\ndata: ' + JSON.stringify(event) + '\n\n');
          if (!accepted) await once(res, 'drain', { signal: disconnect.signal });
        }
        if (events.length < limit) {
          res.write(': keep-alive\n\n');
          await delay(2000, undefined, { signal: disconnect.signal });
        }
        events = await this.workflows.events(userId, id, after, limit);
      }
    } catch (error) {
      if (!disconnect.signal.aborted) res.destroy(error instanceof Error ? error : undefined);
    }
  }
}
