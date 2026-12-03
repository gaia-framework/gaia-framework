import type { RunToolCallCheckpoint } from './RunApproval.js';

const cancellationCode = 'tool_call_cancelled_before_execution';

/** Only unclaimed calls without a recorded outcome can be abandoned safely. */
export function cancelUnclaimedToolCall(call: RunToolCallCheckpoint): RunToolCallCheckpoint {
  if (call.executionStatus !== 'pending' || call.approvalStatus === 'rejected'
    || call.output !== undefined || call.error !== undefined) {
    return call;
  }

  return {
    ...call,
    executionStatus: 'skipped',
    error: {
      code: cancellationCode,
      message: 'Tool call cancelled before execution.'
    }
  };
}

export function isCancelledToolCall(call: RunToolCallCheckpoint): boolean {
  return call.executionStatus === 'skipped' && call.approvalStatus !== 'rejected'
    && call.output === undefined && call.error !== null && typeof call.error === 'object'
    && !Array.isArray(call.error) && call.error.code === cancellationCode;
}
