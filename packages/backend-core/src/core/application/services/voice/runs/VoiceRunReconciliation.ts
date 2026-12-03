import type { ToolSelectionCatalog } from '../../../../domain/ports/services/tools/ToolSelectionCatalog.js';
import { voiceProposalHash } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import type { RunRecoverySnapshotService } from '../../../../domain/services/runs/RunRecoverySnapshotService.js';
import type { Run } from '../../../../domain/models/runs/Run.js';
import type { MessageRepository } from '../../../../domain/ports/repositories/conversations/MessageRepository.js';
import { continuationResult } from '../intake/VoiceDelegationContinuation.js';
import type { CreateVoiceRunRequest } from '../../../dtos/runs/CreateVoiceRunRequest.js';
import type { RunRepository } from '../../../../domain/ports/repositories/runs/RunRepository.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { VoiceToolOperationRepository } from '../../../../domain/ports/repositories/voice/VoiceToolOperationRepository.js';
import { observeLatency, type LatencyLogger } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';

/** Read-only execution facts. The operation guard still checks current authority at admission. */
export async function voiceRunReconciliation(
  voice: CreateVoiceRunRequest | undefined,
  runs: RunRepository,
  sessions?: VoiceSessionRepository,
  operations?: VoiceToolOperationRepository,
  messages?: Pick<MessageRepository, 'getMessage'>,
  recovery?: RunRecoverySnapshotService
) {
  if (!voice?.reconcilesRunIds?.length)
    return undefined;
  if (!sessions || !operations)
    throw new Error('Voice reconciliation evidence is unavailable');

  const authority = await sessions.taskControl(voice.sessionId, voice.userId, voice.taskId);

  if (!authority)
    throw new Error('Voice reconciliation authority is unavailable');

  const priorRuns = await Promise.all([...new Set(voice.reconcilesRunIds)].map(async runId => {
    const run = await runs.getById(runId);

    if (!run || run.userId !== voice.userId || run.conversationId !== voice.conversationId)
      throw new Error('Voice reconciliation Run ownership mismatch');

    const recorded = await operations.list(runId, voice.userId);

    if (recorded.some(operation => operation.sessionId !== voice.sessionId || operation.taskId !== voice.taskId))
      throw new Error('Voice reconciliation operation ownership mismatch');

    const recordedResult = await recordedRunResult(runId, run, voice, messages, recovery);

    return {
      runId,
      status: run.status,
      ...(recordedResult ? { recordedResult } : {}),
      newOperationsBlocked: authority.state === 'cancelled' || authority.runId !== runId,
      operations: recorded.map(operation => ({
        providerCallId: operation.providerCallId,
        functionName: operation.functionName,
        state: operation.state
      }))
    };
  }));

  return {
    evidence: JSON.stringify({ observedAt: Date.now(), priorRuns }),
    priorWorkUnexecuted: priorRuns.every(run => run.newOperationsBlocked && !run.recordedResult
      && run.operations.every(operation => operation.state === 'not_executed'))
  };
}

/** Bind a presentation hint to this admission and the currently registered tool contract. */
export function bindCorrectedToolAnswer(voice: CreateVoiceRunRequest, priorWorkUnexecuted: boolean | undefined,
  catalog?: ToolSelectionCatalog, logger?: LatencyLogger) {
  const answer = voice.correctedToolAnswer;
  if (!answer) return;

  const fallback = (reason: string) => {
    observeLatency(logger, 'voice.corrected_result.admission', { runId: voice.runId, reason });
    return undefined;
  };
  if (!priorWorkUnexecuted || !voice.reconcilesRunIds?.length) return fallback('prior_work_unreconciled');
  if (answer.runId !== voice.runId || !voice.acceptedInput || answer.sourceHash !== voiceProposalHash(voice.acceptedInput.trim()))
    return fallback('request_mismatch');
  if (voice.requestMediaIds?.length) return fallback('request_has_media');
  if (!catalog?.voiceAnswerFunctions?.([answer.name]).includes(answer.name)) return fallback('tool_ineligible');

  const schema = catalog.schemas?.([answer.name]).find(tool => tool.name === answer.name);
  if (!schema || voiceProposalHash(schema) !== answer.schemaHash) return fallback('schema_mismatch');

  return answer;
}

async function recordedRunResult(
  runId: string,
  run: Run,
  voice: CreateVoiceRunRequest,
  messages?: Pick<MessageRepository, 'getMessage'>,
  recovery?: RunRecoverySnapshotService
): Promise<string | undefined> {
  if (run.resultMessageId) {
    if (!messages)
      throw new Error('Voice reconciliation result reader is unavailable');

    const message = await messages.getMessage(run.resultMessageId);

    if (!message || message.conversationId !== voice.conversationId || message.role !== 'assistant')
      throw new Error('Voice reconciliation result ownership mismatch');

    return continuationResult(message);
  }

  // Cancellation can precede final-message linkage. Existing recovery contains durable tool results.
  if (!recovery)
    return;

  const snapshot = await recovery.getSnapshot(run);

  if (snapshot.runId !== runId || snapshot.conversationId !== voice.conversationId)
    throw new Error('Voice reconciliation recovery ownership mismatch');

  const completed = snapshot.partialMessage?.contentItems.filter(item => item.type === 'tool_invocation'
    && item.status === 'completed') ?? [];

  return completed.length ? continuationResult({ role: 'assistant', conversationId: voice.conversationId, content: completed }) : undefined;
}
