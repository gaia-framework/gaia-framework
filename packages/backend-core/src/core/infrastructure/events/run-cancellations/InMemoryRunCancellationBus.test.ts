import sinon from "sinon";
import { WinstonLoggerService } from "../../services/logging/WinstonLoggerService.js";
import { InMemoryRunCancellationBus } from "./InMemoryRunCancellationBus.js";

describe("InMemoryRunCancellationBus", () => {
  it("publishes cancellation notifications to active listeners and supports unsubscribe", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const bus = new InMemoryRunCancellationBus(loggerService);
    const listener = sinon.stub();

    const unsubscribe = await bus.subscribe("run-1", listener);

    await bus.publish("run-1");
    sinon.assert.calledOnce(listener);

    unsubscribe();

    await bus.publish("run-1");
    sinon.assert.calledOnce(listener);
  });
});