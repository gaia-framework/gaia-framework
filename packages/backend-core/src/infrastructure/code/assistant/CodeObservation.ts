import type { ToolSpec } from '../../../core/infrastructure/ai/tools/base/ToolSpec.js';
import { field, requireCode, type Task } from '../../../modules/code/domain/Session.js';

import { savedChecks } from '../../../modules/code/domain/Routine.js';

type Source = {
  enabled(): boolean;
  routine?(
    owner: string,
    id: string,
    revision: string,
  ): { state: string; savedChecks: string; scheduled: boolean; needsAttention: boolean };
  authority(owner: string): Promise<string>;
  read(owner: string, id: string): Task;
  ci(owner: string, id: string): Promise<{ sha: string; state: string }>;
};

// This tool is deliberately independent of code_workspace. Watchers and Workflows
// can compare these scalar states without receiving any repo or conversation text.
export function codeObservation(source: Source): ToolSpec {
  return {
    id: 'gaiaCodeStatus',
    isEnabled: () => {
      // A fenced Code host must not interrupt discovery of unrelated Assistant tools.
      try {
        return source.enabled();
      } catch {
        return false;
      }
    },
    description: 'Check the status of an existing GAIA Code task.',
    functions: [
      {
        schema: {
          name: 'get_code_task_status',
          description:
            'Read the last saved task state and check result for an exact GAIA Code session ID. For hosted CI supply the exact published GitHub SHA, otherwise pass an empty string. Never starts work.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            required: ['sessionId', 'publishedSha'],
            properties: {
              sessionId: { type: 'string' },
              publishedSha: { type: 'string' },
            },
          },
        },
        handler: async (args, owner, _conversation, context) => {
          requireCode(
            source.enabled() &&
              !context?.contextScope?.projectId &&
              context?.contextScope?.mode !== 'project-only',
            'Code observation unavailable',
            403,
          );
          const id = field(args.sessionId, 64);
          const sha = args.publishedSha;
          requireCode(typeof sha === 'string' && (sha === '' || /^[0-9a-f]{40}$/.test(sha)));
          const authority = await source.authority(owner);
          const row = source.read(owner, id);
          const status = { state: row.state, version: row.version, savedChecks: savedChecks(row) };
          if (!sha) return status;
          requireCode(row.github && row.pushed === sha, 'Publication changed', 409);
          const ci = await source.ci(owner, id);
          requireCode(
            source.enabled() && authority === (await source.authority(owner)),
            'Access changed',
            403,
          );
          requireCode(ci.sha === sha && source.read(owner, id).version === row.version, 'Task changed', 409);
          return { ...status, hostedChecks: ci.state };
        },
      },
      {
        schema: {
          name: 'get_code_routine_status',
          description:
            'Observe the latest session for one approved Code routine and exact definition revision. Returns state, savedChecks, scheduled and needsAttention. No checkout access or side effects.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            required: ['routineId', 'revision'],
            properties: { routineId: { type: 'string' }, revision: { type: 'string' } },
          },
        },
        handler: async (args, owner, _conversation, context) => {
          requireCode(
            source.routine &&
              source.enabled() &&
              !context?.contextScope?.projectId &&
              context?.contextScope?.mode !== 'project-only',
            'Code observation unavailable',
            403,
          );
          await source.authority(owner);
          requireCode(source.enabled(), 'Code observation unavailable', 403);
          return source.routine(owner, field(args.routineId, 80), field(args.revision, 128));
        },
      },
    ],
  };
}
