import { isDeepStrictEqual } from 'node:util';
import type { PendingRunApproval } from '../../../../domain/models/runs/RunApproval.js';
import type { ToolExecutionContext } from '../../../../domain/models/tools/ToolExecutionContext.js';
import type { ToolExecutorExecuteParams } from '../base/ToolExecutor.js';

export const trackingControl = 'control_tracking';
type Decision = { source?: string; decision: string; userId: string; conversationId?: string | null };
type Proof = { callId: string; value: unknown };
const proofs = new WeakMap<ToolExecutionContext, Proof>();

// This native approval controls only read-only tracking. Never issue authority for a
// model's confirmation, another socket owner, an undisplayed value or a durable run.
export function approvedTrackingContext(
  context: ToolExecutionContext,
  pending: PendingRunApproval,
  input: Decision,
): ToolExecutionContext {
  const [call] = pending.gatedToolCalls;
  const preview = call?.displayArguments;
  if (
    input.source !== 'ui' ||
    input.decision !== 'approve' ||
    input.userId !== context.userId ||
    !input.conversationId ||
    context.conversation?.id !== input.conversationId ||
    context.runId ||
    context.workflowOperationId ||
    context.contextScope?.fresh ||
    pending.gatedToolCalls.length !== 1 ||
    call?.toolName !== trackingControl ||
    !call.providerCallId ||
    !preview?.value ||
    preview.redactions?.length ||
    preview.collapsed?.length
  ) {
    throw new Error('An exact in-app decision is required to control tracking.');
  }
  const scoped = Object.freeze({ ...context });
  proofs.set(scoped, { callId: call.providerCallId, value: structuredClone(preview.value) });
  return scoped;
}

export function takeTrackingApproval(params: ToolExecutorExecuteParams) {
  const proof = proofs.get(params.context);
  if (!proof) return;
  proofs.delete(params.context);
  const check = () => {
    if (
      params.toolName !== trackingControl ||
      params.providerToolCallId !== proof.callId ||
      !isDeepStrictEqual(params.toolArguments, proof.value)
    )
      throw new Error('Tracking approval does not match.');
  };
  check();
  return check;
}
