import { expect } from "chai";
import sinon from "sinon";
import { ToolExecutionFailure, toModelVisibleToolFailure } from "../../../../core/infrastructure/ai/tools/executors/ToolExecutionFailure.js";
import { WebsocketLocalAgentResponseCommand } from "./WebsocketLocalAgentResponseCommand.js";

describe("WebsocketLocalAgentResponseCommand", () => {
  it("settles successful local-agent responses", async () => {
    const coordinator = { settle: sinon.stub() };
    const command = new WebsocketLocalAgentResponseCommand({
      debug: sinon.stub(),
    } as any, coordinator as any);

    await command.execute({
      message: { data: { id: "action-1", success: true, payload: { cwd: "C:/repo" } } },
    } as any);

    expect(coordinator.settle.calledOnceWithExactly(
      "action-1",
      true,
      { cwd: "C:/repo" },
      "connected-device",
    )).to.equal(true);
  });

  it("settles failed local-agent responses as errors", async () => {
    const coordinator = { settle: sinon.stub() };
    const command = new WebsocketLocalAgentResponseCommand({
      debug: sinon.stub(),
    } as any, coordinator as any);

    await command.execute({
      message: { data: { id: "action-2", success: false, error: "denied" } },
    } as any);

    expect(coordinator.settle.calledOnceWithExactly(
      "action-2",
      false,
      "denied",
      "connected-device",
    )).to.equal(true);
  });

  it("preserves an allowlisted camera-busy failure without exposing device strings", async () => {
    const coordinator = { settle: sinon.stub() };
    const command = new WebsocketLocalAgentResponseCommand({
      debug: sinon.stub(),
    } as any, coordinator as any);

    await command.execute({
      message: { data: { id: "action-3", success: false, error: "camera_busy_streaming" } },
    } as any);

    const failure = coordinator.settle.firstCall.args[2];
    expect(failure).to.be.instanceOf(ToolExecutionFailure);
    expect(toModelVisibleToolFailure(failure)).to.deep.equal({
      ok: false,
      error: {
        code: "camera_busy_streaming",
        message: "The camera is busy with an active live stream.",
        retryable: false,
        outcome: "not_executed",
      },
    });
  });
});
