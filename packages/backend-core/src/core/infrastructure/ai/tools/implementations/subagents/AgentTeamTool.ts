import { inject, injectable } from 'inversify';
import { z } from 'zod';
import { BaseTool } from '../../base/BaseTool.js';
import type { ToolFunctionSpec } from '../../base/ToolSpec.js';
import CoreTypes from '../../../../di/types.js';
import { AgentTeamAppService, type TeamRequest } from '../../../../../application/services/subagents/AgentTeamAppService.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import type { FunctionToolParameters } from '../../../../../domain/models/tools/schemas/FunctionToolSchema.js';
import { TeamError, type AgentTeam, type TeamTask } from '../../../../../domain/models/subagents/AgentTeam.js';
import { taskFor } from '../../../../../domain/services/subagents/AgentTeamPlan.js';
import { Assign, Decide, Edit, Key, Note, Plan } from '../../../../api/v1/requests/subagents/AgentTeamSchemas.js';

const Read = z.strictObject({
  key: Key.optional(),
  after: z.number().int().min(0).optional(),
}).refine(input => input.key === undefined || input.after === undefined);
const Assignment = Assign.extend({ key: Key });
const Decision = Decide.extend({ key: Key });

/** Keep board, binding and task revisions distinct in model context. */
function references(board: AgentTeam, task: TeamTask) {
  const attempt = task.attempts.at(-1);
  const expectedTaskRevision = task.revision;
  const expectedBindingRevision = board.roles.find(role => role.key === task.role)?.bindingRevision;
  if (task.state === 'ready') return { assignWith: { key: task.key, expectedTaskRevision, expectedBindingRevision } };
  if (attempt && (task.state === 'review' || task.state === 'blocked')) {
    return { decideWith: { key: task.key, expectedTaskRevision, attempt: attempt.attempt, childRunId: attempt.childRunId } };
  }

  return {};
}

function compact(board: AgentTeam) {
  return {
    revision: board.revision, status: board.status, roles: board.roles,
    tasks: board.tasks.map(task => ({
      key: task.key, role: task.role, revision: task.revision, state: task.state, dependsOn: task.dependsOn,
      ...references(board, task),
      reason: task.reason?.slice(0, 240), findings: task.findings?.map(item => item.key),
    })),
  };
}

/** Keep the provider schema portable. The shared strict command schemas validate actual arguments. */
function parameters(schema: z.ZodType): FunctionToolParameters {
  return JSON.parse(JSON.stringify(z.toJSONSchema(schema, { io: 'input' }), (key, value) => {
    if (['$schema', 'format', 'pattern'].includes(key) || (key === 'maximum' && value === Number.MAX_SAFE_INTEGER)) return undefined;
    if (key === 'type' && value === 'integer') return 'number';
    return value;
  }));
}

@injectable()
export class AgentTeamTool extends BaseTool {
  id = 'agent_teams';
  description = 'Coordinate approved team assignments within the current Run.';
  requiresExplicitSelection = true;

  constructor(@inject(CoreTypes.AgentTeamAppService) private readonly service: AgentTeamAppService) {
    super();
  }

  getEnabledOverride() {
    return true;
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      this.tool('team_plan', 'Create one team plan. Choose short unique role and task keys. List tasks with verifiable acceptance criteria. Does not start work.', Plan,
        input => ({ kind: 'plan', ...input })),
      this.tool('team_edit', 'Update or add roles and unassigned tasks by key, using the current board revision.', Edit,
        input => ({ kind: 'edit', ...input })),
      this.tool('team_read', 'Read the current plan, one task by key with review evidence, or events after a sequence number. Omit unused fields.', Read),
      this.tool('team_assign', 'Start one ready task. Copy all assignWith fields from the plan. Use inputs [] or selected findings from accepted dependencies.', Assignment,
        ({ key, ...assignment }) => ({ kind: 'assign', key, assignment })),
      this.tool('team_decide', 'Review an exact task attempt. Copy all decideWith fields from team_read, including childRunId, attempt and expectedTaskRevision. Accept evidence, revise, block or abandon with a reason. Cannot approve tools.', Decision,
        ({ key, ...decision }) => ({ kind: 'decide', key, decision })),
      this.tool('team_send', 'Send a short data note to an active, opted-in task by key. No approval or instruction transfer.', Note),
      this.tool('team_inbox', 'Read new untrusted notes for this assignment. Do not poll or wait for notes.', z.strictObject({})),
    ];
  }

  private tool<T extends z.ZodType>(name: string, description: string, schema: T, convert?: (args: z.output<T>) => TeamRequest): ToolFunctionSpec {
    return {
      schema: { name, description, parameters: parameters(schema) },
      approval: { mode: 'allow' },
      handler: async (args, userId, _conversationId, context) => {
        const { root, operation } = this.authority(name, userId, context);

        try {
          const input = schema.parse(args);
          if (name === 'team_read') {
            const { key, after } = Read.parse(input);
            if (after !== undefined) return await this.service.events(userId, root, after, 20);

            const board = await this.service.read(userId, root, true);
            if (!key) return compact(board);
            const task = taskFor(board, key);

            return { task, boardRevision: board.revision, ...references(board, task) };
          }
          if (!convert) return await this.service.notes(userId, root, operation, name === 'team_send' ? Note.parse(input) : undefined);

          const result = await this.service.command(userId, root, convert(input), operation, 'lead');
          return name === 'team_assign' ? result : compact(result as AgentTeam);
        } catch (error) {
          if (error instanceof z.ZodError)
            return { error: 'invalid_team_request', fields: error.issues.map(item => item.path.join('.')) };
          if (error instanceof TeamError) return { error: error.code, message: error.message };
          throw error;
        }
      },
    };
  }

  private authority(name: string, userId: string, context?: ToolExecutionContext) {
    const peer = name === 'team_send' || name === 'team_inbox';
    if (!context?.runId || !context.invocation?.providerToolCallId || context.userId !== userId ||
        !(peer ? context.subagentBudget : context.subagentCoordination))
      throw new AppError(403, 'Tool is unavailable for this assignment.', { code: 'tool_scope_denied' });

    return { root: context.runId, operation: context.runId + ':' + context.invocation.providerToolCallId };
  }
}
