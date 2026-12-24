import type { AgentTeamAppService } from '../../../../../application/services/subagents/AgentTeamAppService.js';
import { inject, injectable, optional } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { z } from 'zod';
import CoreTypes from '../../../../di/types.js';
import { BaseTool } from '../../base/BaseTool.js';
import type { ToolFunctionSpec } from '../../base/ToolSpec.js';
import { SubagentProgressService } from '../../../../../application/services/subagents/SubagentProgressService.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';

const Report = z.object({ message: z.string().trim().min(1).max(2000) }).strict();

/** Selected only for admitted child Runs; the destination is never a model argument. */
@injectable()
export class SubagentReportTool extends BaseTool {
  id = 'subagent_progress';
  description = 'Report meaningful progress to the parent while continuing the assignment.';

  constructor(
    @inject(CoreTypes.SubagentProgressService) private readonly progress: SubagentProgressService,
    @inject(CoreTypes.ConfigService) _config: ConfigService,
    @inject(CoreTypes.AgentTeamAppService) @optional() private readonly teams?: AgentTeamAppService,
  ) {
    super();
  }

  getEnabledOverride(): boolean {
    // Reporting remains available to admitted workers while new delegation is disabled.
    // The handler and coordinator still enforce captured ownership and Run authority.
    return true;
  }

  getFunctions(): ToolFunctionSpec[] {
    return [{
      schema: {
        name: 'subagent_report',
        description: 'Send a concise factual progress update to the parent. Continue working afterwards. Report milestones or blockers, not hidden reasoning or repetitive status. Avoid closely spaced reports; if reported is false, continue the assignment without retrying that milestone.',
        parameters: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
          additionalProperties: false,
        },
      },
      approval: { mode: 'allow' },
      handler: async (args, userId, _conversationId, context) => {
        if (!context?.subagentBudget || context.userId !== userId || !context.runId || !context.invocation?.providerToolCallId) {
          throw new AppError(403, 'Only an admitted worker can report progress.', { code: 'tool_scope_denied' });
        }

        const message = Report.parse(args).message;
        try {
          const result = await this.progress.report(userId, context.runId, context.invocation.providerToolCallId, message);
          if (this.teams && context.selectedFunctionNames?.includes('team_inbox'))
            return this.teams.deliverAtCheckpoint(userId, context.runId, context.invocation.providerToolCallId, result);
          return result;
        } catch (error) {
          if (!(error instanceof AppError) || error.code !== 'subagent_report_limit') throw error;

          return { reported: false, reason: 'report_limit',
            message: 'This progress report was not sent because the reporting limit was reached. Continue the assignment without repeating this milestone.' };
        }
      },
    }];
  }
}
