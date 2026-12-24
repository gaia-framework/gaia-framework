import { matchesSchema } from '../../domain/WorkflowInterpreter.js';
import { withinBudget } from '../../domain/WorkflowValidation.js';
import { v5 as uuid } from 'uuid';
import type { Conversation } from '../../../../core/domain/models/conversation/Conversation.js';
import type { ContextScope } from '../../../../core/domain/models/projects/ContextScope.js';
import type { RunAppService } from '../../../../core/application/services/runs/RunAppService.js';
import { automationChildRunId } from '../../../../core/application/services/runs/AutomationRunIdentity.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { WorkflowEffectCommand, WorkflowEffectResult } from '../../application/WorkflowEffects.js';
import { agentInput, WorkflowCapabilityAccess } from './WorkflowCapabilityAccess.js';

export class WorkflowAgentRuns {
  constructor(
    private readonly access: WorkflowCapabilityAccess,
    private readonly resolveRuns: () => RunAppService,
  ) {}

  async execute(
    command: WorkflowEffectCommand,
    scope: ContextScope,
    signal?: AbortSignal,
  ): Promise<WorkflowEffectResult> {
    const input = agentInput.parse(command.input);
    if (!!input.teamId !== !!input.teamRevision)
      throw new AppError(400, 'Select a saved team and its revision.');
    const conversation = await this.conversation(command, scope, input);
    const conversationId = conversation.id!;
    await this.access.assertFunctions(command.ownerId, scope, input.tools, conversationId);
    signal?.throwIfAborted();
    this.access.assertWritesEnabled();
    const identity = this.identity(command, scope);
    const runs = this.resolveRuns();
    const child = await runs.createWorkflowRun(
      {
        userId: command.ownerId,
        conversationId,
        model: input.model,
        content: [{ type: 'text', text: input.prompt }],
        tools: input.tools.map((name) => ({ name })),
      },
      { ...identity, teamId: input.teamId, teamRevision: input.teamRevision },
    );
    const result = await runs.getRunResult(child.runId, command.ownerId);
    if (!result || result.status === 'queued' || result.status === 'running')
      return { status: 'waiting', reference: child.runId };
    if (result.status !== 'completed') {
      return {
        status: 'failed',
        code: childFailureCode(result.errorCode, result.status),
        message: result.errorMessage ?? 'The GAIA Run did not complete.',
      };
    }
    // Retain canonical message references. Hydrated Media URLs may contain short-lived access credentials.
    const content = Array.isArray(result.message?.content) ? result.message.content : [];
    const text = content
      .filter((part: { type: string }) => part.type === 'text')
      .map((part: { text: string }) => part.text)
      .join('\n');
    const structured = input.resultSchema ? requiredResult(text, input.resultSchema) : structuredResult(text);
    if ('status' in structured) return structured;
    const media = content.flatMap((part: { type: string; mediaId?: string }) =>
      'mediaId' in part && typeof part.mediaId === 'string' ? [{ mediaId: part.mediaId, type: part.type }] : [],
    );
    return {
      status: 'completed',
      output: {
        runId: child.runId,
        conversationId,
        messageId: result.message?.id ?? null,
        text,
        ...structured,
        ...(media.length ? { media } : {}),
      },
    };
  }

  async cancel(command: WorkflowEffectCommand, scope: ContextScope): Promise<void> {
    const runId = automationChildRunId(command.ownerId, this.identity(command, scope));
    const runs = this.resolveRuns();
    if (await runs.getRun(runId, command.ownerId)) await runs.cancelRun(runId, command.ownerId);
  }

  private identity(command: WorkflowEffectCommand, contextScope: ContextScope) {
    return {
      contextScope,
      workflowRunId: command.workflowRunId,
      stepId: command.stepId,
      operationId: command.operationId,
    };
  }

  private async conversation(
    command: WorkflowEffectCommand,
    scope: ContextScope,
    input: ReturnType<typeof agentInput.parse>,
  ): Promise<Conversation> {
    const { conversations, models } = this.access.services;
    const userId = command.ownerId;
    const id = command.conversationId ?? uuid(command.operationId, '7f6eb836-6c65-4d3d-a9bb-497f9b0360fb');
    const find = () => conversations.getConversation({ userId, id });
    let found = await find();
    if (command.conversationId && !found) throw new AppError(404, 'Workflow conversation unavailable.');
    if (!found) {
      try {
        await conversations.createConversation(
          {
            userId,
            title: 'Workflow · ' + command.stepId,
            source: 'workflow',
            sourceConversationId: command.operationId,
            model: input.model ?? models.getDefaultModel(),
            assistantId: input.assistantId,
            projectId: scope.projectId,
            delegation: input.teamId ? { enabled: true, mode: 'team', teamId: input.teamId } : { enabled: false },
          },
          undefined,
          { conversationId: id },
        );
      } catch (error) {
        if (!(await find())) throw error;
      }
      found = await find();
    }
    return verifyConversation(found, command, scope, input.assistantId);
  }
}

function verifyConversation(
  found: Conversation | undefined | null,
  command: WorkflowEffectCommand,
  scope: ContextScope,
  assistantId?: string,
): Conversation {
  if (!found || (found.projectId ?? null) !== scope.projectId)
    throw new AppError(409, 'The workflow conversation changed.');
  if (!command.conversationId && (found.source !== 'workflow' || found.sourceConversationId !== command.operationId)) {
    throw new AppError(409, 'Workflow conversation identity conflict.');
  }
  if (assistantId && found.assistantId !== assistantId)
    throw new AppError(409, 'The bound conversation uses a different assistant.');
  return found;
}

function childFailureCode(code: unknown, status: string): string {
  if (typeof code !== 'string') return 'workflow_child_' + status;
  if (/refus|content_filter|safety_block/i.test(code)) return 'workflow_agent_refused';
  if (/truncat|output_limit|max_tokens|length_limit/i.test(code)) return 'workflow_agent_truncated';
  return 'workflow_child_' + status;
}

function requiredResult(
  text: string,
  schema: NonNullable<ReturnType<typeof agentInput.parse>['resultSchema']>,
): { data: unknown } | { status: 'failed'; code: string; message: string } {
  try {
    if (Buffer.byteLength(text) > 65536) throw new Error();
    const data: unknown = JSON.parse(text);
    if (withinBudget(data, 65536) && matchesSchema(schema, data)) return { data };
  } catch {
    /* Missing, over-budget or invalid JSON follows the same declared output contract. */
  }
  return {
    status: 'failed',
    code: 'workflow_agent_result_invalid',
    message: 'The agent result does not satisfy the declared schema.',
  };
}

export function structuredResult(text: string): { data?: Record<string, unknown> } {
  if (text.length > 65536 || !text.trimStart().startsWith('{')) return {};
  try {
    const data = JSON.parse(text);
    return withinBudget(data, 65536) ? { data } : {};
  } catch {
    return {};
  }
}
