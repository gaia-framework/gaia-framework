import { randomUUID } from 'node:crypto';
import type { ToolSpec } from '../../../core/infrastructure/ai/tools/base/ToolSpec.js';
import { field, requireCode } from '../../../modules/code/domain/Session.js';
import { digest } from '../../../modules/code/infrastructure/persistence/Journal.js';

type Source = {
  enabled(): boolean;
  authority(owner: string, conversation: string): Promise<unknown>;
};

const confirmation =
  'Your coding task is ready to review in chat. Choose a repository and start the task there. No work has started.';

// A suggestion lives only in the Assistant transcript. The tool has no checkout,
// repository enumeration, task dispatch or publication capability.
export function codeDelegation(source: Source): ToolSpec {
  function enabled() {
    try {
      return source.enabled();
    } catch {
      return false;
    }
  }
  return {
    id: 'gaiaCodeDelegation',
    requiresExplicitSelection: true,
    description: 'Prepare a repository task for the user to review in GAIA Assistant.',
    isEnabled: enabled,
    functions: [
      {
        schema: {
          name: 'prepare_code_task',
          description:
            'Use when the user asks to delegate work in a repository, such as fixing a failing test or reviewing a branch. Answer snippet and general programming questions directly instead. Summarize just the requested work, including any stated repository and constraints. Exclude secrets, unrelated personal context and approvals. The user selects a target and starts work separately. Never claim a job started or a change was made.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              task: {
                type: 'string',
                description: 'Concise standalone instructions for the coding agent, up to 1500 characters.',
              },
            },
            required: ['task'],
          },
        },
        handler: async (args, owner, conversation, context) => {
          requireCode(
            enabled() &&
              !!conversation &&
              context?.userId === owner &&
              (!context.conversation || context.conversation.id === conversation) &&
              !context?.workflowOperationId &&
              !context?.subagentCoordination &&
              !context?.contextScope?.projectId &&
              context?.contextScope?.mode !== 'project-only',
            'Chat delegation unavailable',
            403,
          );
          const task = field(args.task, 1500).trim();
          await source.authority(owner, conversation);
          requireCode(enabled(), 'Chat delegation unavailable', 403);
          const id = digest(
            JSON.stringify([owner, conversation, context?.invocation?.toolInvocationId ?? randomUUID()]),
          );
          return { status: 'draft', id, task, confirmation };
        },
        resultDisplay: (value) => {
          const draft = value as { status?: unknown; id?: unknown; task?: unknown } | undefined;
          if (draft?.status !== 'draft' || typeof draft.id !== 'string' || typeof draft.task !== 'string')
            return null;
          return { status: 'draft', id: draft.id, task: draft.task };
        },
        voiceAnswer: (value) =>
          (value as { status?: unknown } | undefined)?.status === 'draft' ? confirmation : undefined,
        voiceAnswerCoverage:
          'Only confirms that a coding draft is ready for review. No execution or repository access.',
      },
    ],
  };
}
