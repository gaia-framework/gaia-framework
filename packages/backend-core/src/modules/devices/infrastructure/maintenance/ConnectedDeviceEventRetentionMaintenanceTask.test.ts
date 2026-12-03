import { expect } from "chai";
import sinon from "sinon";
import { ConnectedDeviceEventRetentionMaintenanceTask } from "./ConnectedDeviceEventRetentionMaintenanceTask.js";

describe("ConnectedDeviceEventRetentionMaintenanceTask", () => {
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("forwards maintenance cancellation to event pruning", async () => {
    const configService = {
      getOptionalBoolean: sandbox.stub(),
      getOptionalNumber: sandbox.stub().returns(undefined),
    };
    const loggerService = {
      debug: sandbox.stub(),
    };
    const connectedDeviceAppService = {
      pruneEvents: sandbox.stub().resolves({
        deletedOldEvents: 0,
        deletedOverflowEvents: 0,
      }),
    };
    const task = new ConnectedDeviceEventRetentionMaintenanceTask(
      configService as any,
      loggerService as any,
      connectedDeviceAppService as any,
    );
    const abortController = new AbortController();

    await task.run({
      now: new Date("2026-07-10T12:00:00.000Z"),
      trigger: "interval",
      abortSignal: abortController.signal,
    });

    expect(
      connectedDeviceAppService.pruneEvents.firstCall.args[0].abortSignal,
    ).to.equal(abortController.signal);
  });
});
