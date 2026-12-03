import { expect } from "chai";
import type { RunApprovalCheckpoint, RunToolCallCheckpoint } from "../../../../../../../domain/models/runs/RunApproval.js";
import { buildOpenAIApprovalContinuationContext } from "./OpenAIApprovalContinuationContext.js";

const call = (patch: Partial<RunToolCallCheckpoint> = {}): RunToolCallCheckpoint => ({
  providerCallId: "original-call",
  toolName: "action",
  toolArguments: { secret: "private" },
  toolArgumentsHash: "hash",
  approvalRequired: true,
  approvalStatus: "approved",
  executionStatus: "succeeded",
  output: { sensitive: "private-result" },
  ...patch,
});
const checkpoint = (toolCalls: RunToolCallCheckpoint[]): RunApprovalCheckpoint => ({
  id: "checkpoint",
  runId: "run",
  approvalRequestId: "exact-approval",
  provider: "openai_responses",
  status: "consumed",
  baseSnapshotRunId: "run",
  baseMessageCount: 1,
  continuationDelta: [],
  toolCalls,
  createdAt: new Date(0),
  updatedAt: new Date(0),
});

describe("OpenAI approval continuation context", () => {
  it("reports accepted exact consent and recorded outcomes without duplicating private arguments or results", () => {
    const items = buildOpenAIApprovalContinuationContext(checkpoint([call()]));

    expect(items).to.have.length(1);
    expect(JSON.stringify(items)).to.include("exact-approval").and.include("original-call");
    expect(JSON.stringify(items)).to.include("approved").and.include("succeeded");
    expect(JSON.stringify(items)).not.to.include("private");
  });

  it("keeps rejected, failed and skipped outcomes distinct from success", () => {
    const items = buildOpenAIApprovalContinuationContext(checkpoint([
      call({ approvalStatus: "rejected", executionStatus: "skipped" }),
      call({ providerCallId: "failed-call", executionStatus: "failed" }),
    ]));

    expect(JSON.stringify(items)).to.include("rejected").and.include("skipped").and.include("failed");
  });

  it("does not claim execution when an approved operation fails its pre-execution guard", () => {
    const items = buildOpenAIApprovalContinuationContext(checkpoint([
      call({ executionStatus: "failed", output: { outcome: "not_executed" } }),
      call({ providerCallId: "skipped-call", executionStatus: "skipped" }),
    ]));
    const context = JSON.stringify(items);

    expect(context).to.include("approval alone does not establish execution");
    expect(context).to.include("failed before execution").and.include("skipped");
    expect(context).not.to.include("Approved gated operations ran");
    expect(context).not.to.include("not_executed");
  });

  it("does not imply approval for pending, ungated or unexecuted calls", () => {
    expect(buildOpenAIApprovalContinuationContext(checkpoint([
      call({ approvalStatus: "pending" }), call({ approvalRequired: false }),
      call({ executionStatus: "pending" }), call({ executionStatus: "executing" }),
    ]))).to.deep.equal([]);
  });
});
