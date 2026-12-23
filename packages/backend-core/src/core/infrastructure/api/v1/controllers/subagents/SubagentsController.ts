import { inject, injectable } from 'inversify';
import type { NextFunction, Response } from 'express';
import { z } from 'zod';
import CoreTypes from '../../../../di/types.js';
import { AgentTeamAppService } from '../../../../../application/services/subagents/AgentTeamAppService.js';
import { SubagentAppService } from '../../../../../application/services/subagents/SubagentAppService.js';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { SubagentStateError } from '../../../../../domain/models/subagents/Subagent.js';
import type { ContentItem } from '../../../../../domain/models/messages/Message.js';
import {
  SpawnSubagentRequestSchema,
  SubagentRunRequestSchema,
  SubagentListRequestSchema,
  SubagentIdempotencyKeySchema,
} from '../../requests/subagents/SubagentRequestSchemas.js';

@injectable()
export class SubagentsController {
  constructor(
    @inject(CoreTypes.SubagentAppService) private readonly service: SubagentAppService,
    @inject(CoreTypes.AgentTeamAppService) private readonly teams: AgentTeamAppService,
  ) {}

  async handle(action: 'spawn' | 'list' | 'get' | 'createRun' | 'listRuns' | 'close', req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.userId) {
        throw new AppError(401, 'Unauthorized');
      }

      const id = z.uuid().parse(req.params.runId ?? req.params.subagentId);
      const userId = req.userId;

      switch (action) {
        case 'spawn': {
          const worker = await this.service.spawn(userId, id, SpawnSubagentRequestSchema.parse(req.body), this.key(req));
          return res.location(`${req.baseUrl.replace(/\/runs$/, '')}/subagents/${worker.id}`).status(201).json(worker);
        }
        case 'createRun': {
          const request = SubagentRunRequestSchema.parse(req.body);
          const run = await this.service.createRun(userId, id, request.content as ContentItem[], this.key(req), request.parentRunId);
          return res.location(`${req.baseUrl.replace(/\/subagents$/, '')}/runs/${run.id}`).status(201).json(run);
        }
        case 'list': {
          const page = SubagentListRequestSchema.parse(req.query);
          const workers = await this.service.list(userId, id, page.limit, page.cursor);
          return res.json({ ...workers, ...await this.teams.summary(userId, id) });
        }
        case 'listRuns': {
          const page = SubagentListRequestSchema.parse(req.query);
          return res.json(await this.service.listRuns(userId, id, page.limit, page.cursor));
        }
        case 'get':
          return res.json(await this.service.get(userId, id));
        case 'close': {
          const worker = await this.service.close(userId, id);
          return res.status(worker.state === 'closed' ? 200 : 202).json(worker);
        }
      }
    } catch (error) {
      if (error instanceof z.ZodError) {
        return next(new AppError(400, 'Invalid subagent request.', { code: 'invalid_subagent_request' }));
      }

      if (error instanceof SubagentStateError) {
        return next(new AppError(error.code === 'not_found' ? 404 : 409, error.message, { code: `subagent_${error.code}` }));
      }

      return next(error);
    }
  }

  private key(req: AuthenticatedRequest): string {
    return SubagentIdempotencyKeySchema.parse(req.get('Idempotency-Key'));
  }
}
