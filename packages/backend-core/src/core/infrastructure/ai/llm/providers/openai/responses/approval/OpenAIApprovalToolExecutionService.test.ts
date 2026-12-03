import { expect } from "chai";
import sinon from "sinon";
import { OpenAIApprovalToolExecutionService } from "./OpenAIApprovalToolExecutionService.js";
import { RunApprovalCheckpoint, RunToolCallCheckpoint } from "../../../../../../../domain/models/runs/RunApproval.js";

describe("OpenAIApprovalToolExecutionService", () => {
  it('delivers a large durable screenshot as image content from its canonical receipt, including resume', async () => {
    const imageOutput = [{ type: 'input_image', image_url: `data:image/png;base64,${Buffer.alloc(40_000, 7).toString('base64')}` }];
    const canonical = [{ type: 'input_image', mediaId: 'owned-stored-screenshot' }];
    const call: RunToolCallCheckpoint = { providerCallId: 'screenshot', toolName: 'workspace_gui_screenshot',
      toolArguments: {}, toolArgumentsHash: 'hash', approvalRequired: false, approvalStatus: 'not_required', executionStatus: 'pending' };
    let saved: RunApprovalCheckpoint = { id: 'checkpoint', runId: 'run', approvalRequestId: null, provider: 'openai_responses',
      status: 'approved', durableExecution: true, baseSnapshotRunId: 'run', baseMessageCount: 0,
      continuationDelta: [], toolCalls: [call], createdAt: new Date(), updatedAt: new Date() };
    const service = {
      hashToolArguments: sinon.stub().returns('hash'),
      claimCheckpointToolCallsForExecution: sinon.stub().callsFake(async () => saved.toolCalls.filter(item => item.executionStatus === 'pending')),
      getActiveCheckpointForRun: sinon.stub().callsFake(async () => saved),
      recordCheckpointToolCallResults: sinon.stub().callsFake(async (_id, results) => {
        expect(results[0].output).to.deep.equal(imageOutput);
        saved = { ...saved, toolCalls: [{ ...call, executionStatus: 'succeeded', output: canonical }] };
        return saved;
      }),
      resolveToolResult: sinon.stub().callsFake(async (value, userId) => {
        // The unchanged media owner resolves only the already-authorized canonical reference.
        expect(value).to.deep.equal(canonical);
        expect(userId).to.equal('owner');
        return imageOutput;
      }),
    };
    const execute = sinon.stub().resolves(imageOutput);
    const owner = new OpenAIApprovalToolExecutionService({ runApprovalService: service as never,
      toolExecutor: { execute } as never, toRunApprovalJsonValue: value => JSON.parse(JSON.stringify(value)) });
    const context = { userId: 'owner', runId: 'run', execution: { durable: true, maxToolCallRounds: null } };
    const first = await owner.resolveCheckpointedToolOutputs({ checkpoint: saved, context });
    const receipt = JSON.stringify(saved);
    const resumed = await owner.resolveCheckpointedToolOutputs({ checkpoint: saved, context });
    expect(JSON.stringify(imageOutput).length).to.be.greaterThan(32_768);
    expect(first).to.deep.equal([{ type: 'function_call_output', call_id: 'screenshot', output: imageOutput }]);
    expect(resumed).to.deep.equal(first);
    expect(JSON.stringify(saved)).to.equal(receipt);
    expect(saved.toolCalls[0].output).to.deep.equal(canonical);
    sinon.assert.calledOnce(execute);
    sinon.assert.calledOnce(service.recordCheckpointToolCallResults);
  });

  it("executes approved checkpointed tool calls with raw checkpoint arguments", async () => {
    const toolCall: RunToolCallCheckpoint = {
      providerCallId: "call-1",
      toolName: "send_message",
      toolArguments: {
        recipient: "pepper@example.com",
        accessToken: "raw-token",
      },
      toolArgumentsHash: "raw-hash",
      approvalRequired: true,
      approvalStatus: "approved",
      executionStatus: "pending",
    };
    const checkpoint: RunApprovalCheckpoint = {
      id: "checkpoint-1",
      runId: "run-1",
      approvalRequestId: "approval-1",
      provider: "openai_responses",
      status: "approved",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [],
      toolCalls: [toolCall],
      createdAt: new Date("2026-05-02T00:00:00.000Z"),
      updatedAt: new Date("2026-05-02T00:00:00.000Z"),
      consumedAt: null,
    };
    const runApprovalService = {
      hashToolArguments: sinon.stub().returns("raw-hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([{ ...toolCall, executionStatus: "executing" }]),
      recordCheckpointToolCallResults: sinon.stub().resolves(checkpoint),
    };
    const toolExecutor = {
      execute: sinon.stub().resolves({ ok: true }),
    };
    const service = new OpenAIApprovalToolExecutionService({
      runApprovalService: runApprovalService as any,
      toolExecutor: toolExecutor as any,
      toRunApprovalJsonValue: (value) => JSON.parse(JSON.stringify(value)),
    });

    await service.resolveCheckpointedToolOutputs({
      checkpoint,
      context: { userId: "user-1", conversation: { id: "conversation-1" } },
    });

    sinon.assert.calledOnce(toolExecutor.execute);
    expect(toolExecutor.execute.firstCall.args[0]).to.deep.include({
      toolName: "send_message",
      context: { userId: "user-1", conversation: { id: "conversation-1" } },
    });
    expect(toolExecutor.execute.firstCall.args[0].toolArguments).to.equal(JSON.stringify({
      recipient: "pepper@example.com",
      accessToken: "raw-token",
    }));
    expect(toolExecutor.execute.firstCall.args[0].toolArguments).not.to.contain("[REDACTED]");
  });

  it("preserves Responses API content arrays when formatting checkpointed outputs", async () => {
    const toolCall: RunToolCallCheckpoint = {
      providerCallId: "call-screenshot",
      toolName: "local_agent_take_screenshot",
      toolArguments: {},
      toolArgumentsHash: "raw-hash",
      approvalRequired: true,
      approvalStatus: "approved",
      executionStatus: "pending",
    };
    const checkpoint: RunApprovalCheckpoint = {
      id: "checkpoint-1",
      runId: "run-1",
      approvalRequestId: "approval-1",
      provider: "openai_responses",
      status: "approved",
      baseSnapshotRunId: "run-1",
      baseMessageCount: 1,
      continuationDelta: [],
      toolCalls: [toolCall],
      createdAt: new Date("2026-05-02T00:00:00.000Z"),
      updatedAt: new Date("2026-05-02T00:00:00.000Z"),
      consumedAt: null,
    };
    const imageOutput = [{
      type: "input_image",
      detail: "high",
      image_url: "data:image/png;base64,abc123",
    }];
    const runApprovalService = {
      hashToolArguments: sinon.stub().returns("raw-hash"),
      claimCheckpointToolCallsForExecution: sinon.stub().resolves([{ ...toolCall, executionStatus: "executing" }]),
      recordCheckpointToolCallResults: sinon.stub().resolves(checkpoint),
    };
    const toolExecutor = {
      execute: sinon.stub().resolves(imageOutput),
    };
    const service = new OpenAIApprovalToolExecutionService({
      runApprovalService: runApprovalService as any,
      toolExecutor: toolExecutor as any,
      toRunApprovalJsonValue: (value) => JSON.parse(JSON.stringify(value)),
    });

    const outputs = await service.resolveCheckpointedToolOutputs({
      checkpoint,
      context: { userId: "user-1" },
    });

    expect(outputs).to.deep.equal([{
      type: "function_call_output",
      call_id: "call-screenshot",
      output: imageOutput,
    }]);
  });
});
