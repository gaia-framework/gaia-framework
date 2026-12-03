import type { Request, Response } from 'express';
import { inject, injectable } from 'inversify';
import { SharedTypes } from '../../../../shared/di/types.js';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { WorkspaceRunPageOptions } from '../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { WorkspaceRenewalAuthenticationError } from '../../domain/errors/WorkspaceRenewalAuthenticationError.js';
import { isLegacyWorkspaceProvider, LEGACY_WORKSPACE_PROVIDERS, workspaceReadMediaType } from './WorkspaceReadRepresentation.js';

@injectable()
export class WorkspaceLifecycleController {
  constructor(
    @inject(SharedTypes.WorkspaceRunAppService) private readonly workspaces: WorkspaceRunAppService,
  ) {}

  async renew(req: Request, res: Response): Promise<void> {
    const token = /^Bearer ([^\s]+)$/.exec(req.header('authorization') ?? '')?.[1];
    const generation: unknown = req.body?.generation;
    if (!token || typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) {
      res.status(401).json({ code: 'workspace_renewal_unauthorized' });
      return;
    }

    try {
      if (!this.workspaces.renewCredentials) throw new Error('Renewal unavailable');
      res.json(await this.workspaces.renewCredentials(String(req.params.runId), token, generation));
    } catch (error) {
      if (error instanceof WorkspaceRenewalAuthenticationError) {
        res.status(401).json({ code: 'workspace_renewal_unauthorized' });
        return;
      }
      res.setHeader('Retry-After', '5');
      res.status(503).json({ code: 'workspace_renewal_unavailable' });
    }
  }

  async list(req: Request, res: Response): Promise<void> {
    const userId = this.userId(req, res);
    if (!userId) return;
    const options = this.pageOptions(req);
    if (!options) {
      res.status(400).json({ code: 'workspace_page_invalid' });
      return;
    }
    res.vary('Accept');
    const mediaType = workspaceReadMediaType(req);
    if (!mediaType) {
      res.status(406).end();
      return;
    }
    const legacy = mediaType === 'application/json';
    if (legacy) options.runnerProviders = LEGACY_WORKSPACE_PROVIDERS;
    const page = this.workspaces.listRetainedRunsPage
      ? await this.workspaces.listRetainedRunsPage(userId, options)
      : { workspaces: await this.workspaces.listRetainedRuns?.(userId, options) ?? [] };
    res.type(mediaType).json(legacy
      ? { ...page, workspaces: page.workspaces.filter(run => isLegacyWorkspaceProvider(run.runnerProvider)) }
      : page);
  }

  async inspect(req: Request, res: Response): Promise<void> {
    const userId = this.userId(req, res);
    if (!userId) return;

    res.vary('Accept');
    const mediaType = workspaceReadMediaType(req);
    if (!mediaType) {
      res.status(406).end();
      return;
    }
    try {
      const run = await this.workspaces.inspectOwnedRun?.(String(req.params.runId), userId);
      if (!run || (mediaType === 'application/json' && !isLegacyWorkspaceProvider(run.runnerProvider))) {
        res.status(404).json({ code: 'workspace_not_found' });
        return;
      }
      res.type(mediaType).json(run);
    } catch {
      res.status(404).json({ code: 'workspace_not_found' });
    }
  }

  async delete(req: Request, res: Response): Promise<void> {
    const userId = this.userId(req, res);
    if (!userId) return;

    const runId = String(req.params.runId);
    try {
      const run = await this.workspaces.inspectOwnedRun?.(runId, userId);
      if (!run) throw new Error('Not found');
    } catch {
      res.status(404).json({ code: 'workspace_not_found' });
      return;
    }

    try {
      if (!this.workspaces.deleteRetainedRun) throw new Error('Deletion unavailable');
      await this.workspaces.deleteRetainedRun(runId, userId);
      res.sendStatus(204);
    } catch {
      res.status(409).json({ code: 'workspace_delete_conflict', error: 'Workspace files could not be deleted; stop active compute and retry.' });
    }
  }

  private userId(req: Request, res: Response): string | undefined {
    const value = (req as Request & { userId?: unknown }).userId;
    if (typeof value === 'string' && value.length > 0) return value;
    res.status(401).json({ code: 'unauthorized' });
    return undefined;
  }

  private pageOptions(req: Request): WorkspaceRunPageOptions | undefined {
    const cursor = req.query.cursor;
    if (cursor !== undefined && (typeof cursor !== 'string'
      || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(cursor))) return undefined;
    const rawLimit = req.query.limit;
    if (rawLimit !== undefined && (typeof rawLimit !== 'string' || !/^\d{1,3}$/.test(rawLimit))) return undefined;
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    if (limit < 1 || limit > 100) return undefined;
    return { cursor, limit };
  }
}
