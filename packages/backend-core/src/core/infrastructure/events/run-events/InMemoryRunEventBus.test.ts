import { expect } from "chai";
import sinon from "sinon";
import { RunStreamObservabilityRecorder } from "../../../domain/services/runs/RunStreamObservabilityRecorder.js";
import { WinstonLoggerService } from "../../services/logging/WinstonLoggerService.js";
import { InMemoryRunEventBus } from "./InMemoryRunEventBus.js";

describe("InMemoryRunEventBus", () => {
  it("delivers 1,000 ordered deltas without per-delta logging", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const streamObservabilityRecorder = {
      observe: sinon.stub(),
      complete: sinon.stub(),
      flush: sinon.stub(),
      stop: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<RunStreamObservabilityRecorder>;
    const bus = new InMemoryRunEventBus(loggerService, streamObservabilityRecorder);
    const receivedSequences: number[] = [];
    const unsubscribe = await bus.subscribe("run-1", event => {
      receivedSequences.push(event.sequence);
    });
    loggerService.debug.resetHistory();

    for (let sequence = 1; sequence <= 1_000; sequence += 1) {
      await bus.publish({
        id: `event-${sequence}`,
        runId: "run-1",
        sequence,
        type: "message.delta",
        payload: { delta: "generated private text" },
        createdAt: new Date(),
      });
    }

    expect(receivedSequences).to.deep.equal(Array.from({ length: 1_000 }, (_, index) => index + 1));
    sinon.assert.notCalled(loggerService.debug);
    sinon.assert.callCount(streamObservabilityRecorder.observe, 2_000);
    const serializedObservations = JSON.stringify(
      streamObservabilityRecorder.observe.getCalls().map(call => call.args),
    );
    expect(serializedObservations).not.to.include("generated private text");

    unsubscribe();
    await bus.stop();
  });
});
