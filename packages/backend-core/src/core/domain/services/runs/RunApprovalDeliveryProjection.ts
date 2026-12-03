import type { PendingRunApproval, RunApprovalCompletedToolCall } from '../../models/runs/RunApproval.js';
import { projectWorkspaceGuiToolResult } from '../tools/WorkspaceGuiToolResultProjection.js';

/** Outbound preview contract only. Canonical checkpoint output and errors remain private and unchanged. */
export function projectPendingRunApprovalForDelivery(approval: PendingRunApproval): PendingRunApproval {
  return projectApprovalPreviewEnvelopeForDelivery(approval) as PendingRunApproval;
}

/** Only the named completedToolCalls preview array is inspected; never opaque provider data. */
export function projectApprovalPreviewEnvelopeForDelivery(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.completedToolCalls)) return value;
  const original = value.completedToolCalls;
  const projected = original.map(projectCompletedPreview);
  return projected.every((item, index) => item === original[index]) ? value : { ...value, completedToolCalls: projected };
}

function projectCompletedPreview(value: unknown): unknown {
  if (!isRecord(value) || typeof value.toolName !== 'string') return value;
  // Only the tool name, success state and result tuple drive policy; metadata never grants execution authority.
  const call = value as unknown as RunApprovalCompletedToolCall;
  const projection = projectWorkspaceGuiToolResult(call.toolName, {
    providerCallId: call.providerCallId,
    executionStatus: call.executionStatus,
    output: call.executionStatus === 'succeeded' ? call.outputPreview : undefined,
    error: call.errorPreview,
  });
  if (projection.kind === 'original') return value;
  const projected: Record<string, unknown> = { ...value, outputPreview: projection.result.output };
  delete projected.errorPreview;

  return projected;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
