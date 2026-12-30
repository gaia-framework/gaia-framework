import type { ToolSpec } from '../../../core/infrastructure/ai/tools/base/ToolSpec.js';
import { requireCode } from '../../../modules/code/domain/Session.js';
import type { WorkspaceCall } from '../CodeWorker.js';

type Invocation = Omit<WorkspaceCall, 'args'>;

export function draftTool(execute: (call: WorkspaceCall) => Promise<unknown>): ToolSpec {
  return {
    id: 'gaiaCodeWorkerDraft',
    description: 'Edit assigned files in the Code workspace',
    isEnabled: true,
    requiresExplicitSelection: true,
    functions: [{
      schema: {
        name: 'code_agent_draft',
        description: 'Read an existing file shared by the lead, then write ' +
          'the entire updated text with its exact revision. To create a file, use revision "new". ' +
          'Use empty strings for unused arguments. Scope shared means applied. Other writes require lead review.',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['read', 'write'] },
            path: { type: 'string' },
            content: { type: 'string' },
            revision: { type: 'string' },
          },
          required: ['action', 'path', 'content', 'revision'],
          additionalProperties: false,
        },
      },
      handler: (args, actor, conversation, context) => {
        requireCode(context?.execution?.durable && context.runId && conversation, 'No worker checkout', 403);
        return execute({ args, actor, conversation, runId: context.runId });
      },
    }],
  };
}

export function reviewTool(review: (call: Invocation, id: string) => Promise<unknown>): ToolSpec {
  return {
    id: 'gaiaCodeParallel',
    description: 'Review Code worker changes',
    isEnabled: true,
    requiresExplicitSelection: true,
    functions: [{
      schema: {
        name: 'code_agent_changes',
        description: 'Review worker changes. Applied files are already in the task. To accept a pending diff, use ' +
          'code_workspace action write with its path, empty content and that file’s applyRevision as revision. ' +
          'Unaccepted drafts are discarded at the end of the turn.',
        parameters: {
          type: 'object',
          properties: { subagentId: { type: 'string' } },
          required: ['subagentId'],
          additionalProperties: false,
        },
      },
      handler: (args, actor, conversation, context) => {
        requireCode(context?.execution?.durable && context.runId && conversation, 'No lead checkout', 403);
        return review({ actor, conversation, runId: context.runId }, args.subagentId);
      },
    }],
  };
}
