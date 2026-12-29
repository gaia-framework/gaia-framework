import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { createHash } from 'node:crypto';
import type { RunVersions } from '../../../../application/dtos/runs/RunInspectionDto.js';
import type { PersistedStartRunInput } from '../../../../domain/models/runs/RunExecutionSnapshot.js';
import { releaseLabel } from '../../../../../shared/utils/diagnostics/release.js';

function ordered(_key: string, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;

  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => compareOrdinalStrings(a, b)));
}

/** Owner-scoped change markers for the admitted configuration. Never hash the transcript or tool payloads. */
export function runVersions(input: PersistedStartRunInput): RunVersions {
  const revision = (section: string, data: unknown) => createHash('sha256')
    .update(JSON.stringify(['v1', input.userId, section, data], ordered))
    .digest('hex').slice(0, 16);
  const { conversationSnapshot, settings, execution } = input;
  const release = releaseLabel();

  return {
    instructions: revision('instructions', input.instructions),
    tools: revision('tools', {
      tools: input.tools?.map(tool => tool.name).sort() ?? [],
      delegation: input.delegationTools?.map(tool => tool.name).sort() ?? [],
    }),
    settings: revision('settings', {
      model: input.model, settings, fast: input.fastMode, streaming: input.providerStreamingEnabled,
    }),
    agent: revision('agent', {
      assistant: conversationSnapshot?.assistantId,
      delegation: conversationSnapshot?.delegation,
      contextScope: input.contextScope?.mode,
      coordination: input.subagentCoordination,
      context: execution?.context,
      durable: execution?.durable,
      rounds: execution?.maxToolCallRounds,
      duration: execution?.maxDurationMs,
      // Absolute deadlines and request-specific identifiers change on every turn.
      budget: execution?.budget && { ...execution.budget, deadlineAt: undefined },
    }),
    release: release === 'unknown' ? undefined : release,
  };
}
