import type { ResponseInputItem } from "openai/resources/responses/responses.js";
import type { RunApprovalCheckpoint } from "../../../../../../../domain/models/runs/RunApproval.js";

/** Factual consent context accompanies results; it never grants execution authority. */
export function buildOpenAIApprovalContinuationContext(
  checkpoint: RunApprovalCheckpoint,
): ResponseInputItem[] {
  const decisions = checkpoint.toolCalls
    .filter(call => call.approvalRequired
      && (call.approvalStatus === "approved" || call.approvalStatus === "rejected")
      && (call.executionStatus === "succeeded" || call.executionStatus === "failed" || call.executionStatus === "skipped"))
    .map(call => ({
      callId: call.providerCallId,
      decision: call.approvalStatus,
      executionStatus: call.executionStatus,
    }));

  if (decisions.length === 0)
    return [];

  return [{
    role: "developer",
    content: "GAIA approval checkpoint outcome (authoritative application state): "
      + JSON.stringify({ approvalRequestId: checkpoint.approvalRequestId, decisions })
      + ". Approval was accepted for calls marked approved; approval alone does not establish execution. "
      + "Use the recorded execution status and function output to describe whether each operation ran, failed before execution or was skipped. "
      + "Rejected operations were not authorized.",
  }];
}
