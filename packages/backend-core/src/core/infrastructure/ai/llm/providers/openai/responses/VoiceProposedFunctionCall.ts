import type { RunApprovalCheckpoint } from '../../../../../../domain/models/runs/RunApproval.js';
import type { ToolInvocationContentItem } from '../../../../../../domain/models/messages/Message.js';
import type { ToolInvocationService } from '../../../../../../domain/services/tools/ToolInvocationService.js';
import { voiceProposalHash } from '../../../../../../domain/models/voice/VoiceFirstToolProposal.js';
import type { ResponseFunctionToolCall } from 'openai/resources/responses/responses.js';
import type { ToolExecutionContext } from '../../../../../../domain/models/tools/ToolExecutionContext.js';
import { observeLatency, type LatencyLogger } from '../../../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';

/** A GAIA-issued call identity stays stable across the Run's normal approval checkpoint. */
export function voiceProposedFunctionCall(context: ToolExecutionContext, resuming: boolean): ResponseFunctionToolCall | undefined {
  const proposal = context.firstToolProposal;
  if (!proposal || resuming || !context.voiceTaskCoordination || proposal.runId !== context.runId
    || !context.selectedFunctionNames?.includes(proposal.name)) return undefined;
  return { type: 'function_call', call_id: 'call_' + proposal.runId, name: proposal.name, arguments: proposal.arguments };
}

function checkpointMismatch(context: ToolExecutionContext, proposal: NonNullable<ToolExecutionContext['voiceAnswerOnResume']>,
  checkpoint: RunApprovalCheckpoint, updates: ToolInvocationContentItem[]) {
  const [call] = checkpoint.toolCalls;
  const [update] = updates;
  // markCheckpointConsumed retains a durable execution boundary until its successor is saved.
  const terminal = checkpoint.status === 'consumed' || checkpoint.durableExecution === true && checkpoint.status === 'executing';
  if (!context.voiceTaskCoordination || proposal.runId !== context.runId || checkpoint.runId !== proposal.runId
    || !checkpoint.approvalRequestId || !terminal) return 'checkpoint_ineligible';
  if (checkpoint.toolCalls.length !== 1 || updates.length !== 1 || update.status !== 'completed')
    return 'not_one_completed_call';
  if (!context.selectedFunctionNames?.includes(proposal.name) || update.functionName !== proposal.name
    || call.toolName !== proposal.name || !call.providerCallId) return 'tool_mismatch';
  if (!call.approvalRequired || call.approvalStatus !== 'approved' || call.executionStatus !== 'succeeded')
    return 'approval_or_execution_incomplete';
}

/** Only the exact, successfully consumed approved call can answer its original single-action request. */
export function resumedVoiceAnswer(context: ToolExecutionContext, checkpoint: RunApprovalCheckpoint,
  updates: ToolInvocationContentItem[], service?: Pick<ToolInvocationService, 'readVoiceAnswer' | 'readVoiceReceipt'>,
  logger?: LatencyLogger): string | undefined {
  const proposal = context.voiceAnswerOnResume;
  if (!proposal) return;

  const observe = (reason: string) => {
    if ('argumentsHash' in proposal) observeLatency(logger, 'voice.corrected_result.resume', { runId: context.runId, reason });
    return undefined;
  };
  const mismatch = checkpointMismatch(context, proposal, checkpoint, updates);
  if (mismatch) return observe(mismatch);

  const [call] = checkpoint.toolCalls;
  if ('argumentsHash' in proposal) {
    if (!checkpoint.durableExecution || checkpoint.baseSnapshotRunId !== proposal.runId || checkpoint.consumedRounds !== 1)
      return observe('checkpoint_lineage_mismatch');
    if (voiceProposalHash(call.toolArguments) !== proposal.argumentsHash) return observe('approved_arguments_mismatch');
  } else {
    if (!proposal.receiptAnswersRequest || call.providerCallId !== 'call_' + proposal.runId) return;
    try {
      if (voiceProposalHash(call.toolArguments) !== voiceProposalHash(JSON.parse(proposal.arguments))) return;
    } catch {
      return;
    }
  }
  const answer = service?.readVoiceAnswer?.(updates[0]) ?? service?.readVoiceReceipt?.(updates[0])?.confirmation;
  observe(answer ? 'used_saved_answer' : 'saved_answer_unavailable');

  return answer;
}
