import { inject, injectable } from 'inversify';
import type { NextFunction, Response } from 'express';
import { z } from 'zod';
import CoreTypes from '../../../../di/types.js';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { TeamError } from '../../../../../domain/models/subagents/AgentTeam.js';
import { SubagentStateError } from '../../../../../domain/models/subagents/Subagent.js';
import { taskFor } from '../../../../../domain/services/subagents/AgentTeamPlan.js';
import { AgentTeamAppService } from '../../../../../application/services/subagents/AgentTeamAppService.js';
import { SubagentIdempotencyKeySchema } from '../../requests/subagents/SubagentRequestSchemas.js';
import { Assign, Cursor, Decide, Edit, Key, Plan, Preset, ReplacePreset } from '../../requests/subagents/AgentTeamSchemas.js';

type Action = 'capabilities' | 'createPreset' | 'replacePreset' | 'deletePreset' | 'get' | 'task' | 'events' | 'plan' | 'edit' | 'assign' | 'decide';

@injectable()
export class AgentTeamsController {
  constructor(@inject(CoreTypes.AgentTeamAppService) private readonly teams: AgentTeamAppService) {}

  async handle(action: Action, req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.userId) throw new AppError(401, 'Unauthorized');
      const key = () => SubagentIdempotencyKeySchema.parse(req.get('Idempotency-Key'));
      const owner = req.userId;
      if (action === 'capabilities') return res.json(await this.teams.capabilities(owner));
      if (action === 'createPreset') {
        const item = await this.teams.preset(owner, key(), { preset: Preset.parse(req.body) });
        return res.status(201).json(item);
      }
      if (action === 'replacePreset') {
        const { expectedRevision, ...preset } = ReplacePreset.parse(req.body);
        return res.json(await this.teams.preset(owner, key(), { id: z.uuid().parse(req.params.id), expectedRevision, preset }));
      }
      if (action === 'deletePreset') {
        const expectedRevision = z.coerce.number().int().positive().parse(req.query.expectedRevision);
        await this.teams.preset(owner, key(), { id: z.uuid().parse(req.params.id), expectedRevision });
        return res.sendStatus(204);
      }

      const root = z.uuid().parse(req.params.runId);
      switch (action) {
        case 'get':
          return res.json(await this.teams.read(owner, root));
        case 'task':
          {
            const taskKey = Key.parse(req.params.key);
            return res.json(taskFor(await this.teams.read(owner, root, false, taskKey), taskKey));
          }
        case 'events': {
          const page = Cursor.parse(req.query);
          return res.json(await this.teams.events(owner, root, page.after, page.limit));
        }
        case 'plan': {
          const board = await this.teams.command(owner, root, { kind: 'plan', ...Plan.parse(req.body) }, key());
          return res.location(req.baseUrl + '/' + root + '/team').status(201).json(board);
        }
        case 'edit':
          return res.json(await this.teams.command(owner, root, { kind: 'edit', ...Edit.parse(req.body) }, key()));
        case 'assign': {
          const result = await this.teams.command(owner, root, {
            kind: 'assign', key: Key.parse(req.params.key), assignment: Assign.parse(req.body),
          }, key()) as { childRunId: string };
          return res.location(req.baseUrl + '/' + result.childRunId).status(202).json(result);
        }
        case 'decide':
          return res.json(await this.teams.command(owner, root, {
            kind: 'decide', key: Key.parse(req.params.key), decision: Decide.parse(req.body),
          }, key()));
      }
    } catch (error) {
      if (error instanceof z.ZodError) return next(new AppError(400, 'Invalid team request.', { code: 'invalid_team_request' }));
      if (error instanceof TeamError) return next(new AppError(error.status, error.message, { code: error.code }));
      if (error instanceof SubagentStateError)
        return next(new AppError(error.code === 'not_found' ? 404 : 409, error.message, { code: 'subagent_' + error.code }));
      return next(error);
    }
  }
}
