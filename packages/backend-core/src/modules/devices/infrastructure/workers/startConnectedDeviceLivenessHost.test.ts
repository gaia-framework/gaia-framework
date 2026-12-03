import { expect } from "chai";
import sinon from "sinon";
import {
  createConnectedDeviceLivenessHostStarter,
  resolveConnectedDeviceLivenessConfig,
} from "./startConnectedDeviceLivenessHost.js";

describe("resolveConnectedDeviceLivenessConfig", () => {
  function config(values: Record<string, number | undefined>) {
    return {
      getOptionalNumber: (key: string) => values[key],
    };
  }

  it("uses the connected-device liveness config values", () => {
    const resolved = resolveConnectedDeviceLivenessConfig(config({
      "connectedDevices.liveness.heartbeatIntervalMs": 20_000,
      "connectedDevices.liveness.sweepIntervalMs": 30_000,
      "connectedDevices.liveness.offlineGraceMs": 45_000,
      "connectedDevices.liveness.leaseDurationMs": 75_000,
    }));

    expect(resolved).to.deep.equal({
      heartbeatIntervalMs: 20_000,
      sweepIntervalMs: 30_000,
      offlineGraceMs: 45_000,
      leaseDurationMs: 75_000,
    });
  });

  it("falls back or clamps unsafe liveness values", () => {
    const resolved = resolveConnectedDeviceLivenessConfig(config({
      "connectedDevices.liveness.heartbeatIntervalMs": Number.NaN,
      "connectedDevices.liveness.sweepIntervalMs": 1_000,
      "connectedDevices.liveness.offlineGraceMs": -1,
    }));

    expect(resolved).to.deep.equal({
      heartbeatIntervalMs: 25_000,
      sweepIntervalMs: 5_000,
      offlineGraceMs: 90_000,
      leaseDurationMs: 120_000,
    });
  });

  it("keeps offline grace safely above the expected heartbeat cadence", () => {
    const resolved = resolveConnectedDeviceLivenessConfig(config({
      "connectedDevices.liveness.heartbeatIntervalMs": 30_000,
      "connectedDevices.liveness.sweepIntervalMs": 30_000,
      "connectedDevices.liveness.offlineGraceMs": 20_000,
    }));

    expect(resolved).to.deep.equal({
      heartbeatIntervalMs: 30_000,
      sweepIntervalMs: 30_000,
      offlineGraceMs: 60_000,
      leaseDurationMs: 120_000,
    });
  });

  it("clamps the default offline grace to the configured heartbeat cadence", () => {
    const resolved = resolveConnectedDeviceLivenessConfig(config({
      "connectedDevices.liveness.heartbeatIntervalMs": 60_000,
      "connectedDevices.liveness.sweepIntervalMs": undefined,
      "connectedDevices.liveness.offlineGraceMs": undefined,
    }));

    expect(resolved).to.deep.equal({
      heartbeatIntervalMs: 60_000,
      sweepIntervalMs: 60_000,
      offlineGraceMs: 120_000,
      leaseDurationMs: 120_000,
    });
  });

  it("uses the distributed lease identity and drains an active sweep on stop", async () => {
    let scheduledSweep: (() => void) | undefined;
    let resolveSweep: (() => void) | undefined;
    const markStaleConnectionsOffline = sinon.stub();
    markStaleConnectionsOffline.onFirstCall().resolves(0);
    markStaleConnectionsOffline.onSecondCall().returns(new Promise<number>((resolve) => {
      resolveSweep = () => resolve(0);
    }));
    const clearSchedule = sinon.stub();
    const start = createConnectedDeviceLivenessHostStarter({
      getLoggerService: () => ({
        info: sinon.stub(),
        error: sinon.stub(),
      }) as never,
      getAppService: () => ({
        markStaleConnectionsOffline,
      }) as never,
      getConfigService: () => config({
        "connectedDevices.liveness.sweepIntervalMs": 5_000,
        "connectedDevices.liveness.leaseDurationMs": 10_000,
      }) as never,
      getRuntimeProfile: () => ({
        deploymentMode: "distributed",
        processRole: "worker",
        instanceId: "worker-1",
        distributed: true,
        hostsApi: false,
        hostsWorkers: true,
      }),
      schedule: callback => {
        scheduledSweep = callback;
        return 1 as never;
      },
      clearSchedule,
    });

    const host = await start();
    scheduledSweep?.();
    await Promise.resolve();
    const stopPromise = host.stop();
    let stopped = false;
    void stopPromise.then(() => {
      stopped = true;
    });
    await Promise.resolve();

    expect(stopped).to.equal(false);
    const lease = markStaleConnectionsOffline.secondCall.args[1];
    expect(lease).to.include({ ownerId: "worker-1" });
    expect(lease.expiresAt.getTime() - lease.now.getTime()).to.equal(10_000);

    resolveSweep?.();
    await stopPromise;

    expect(stopped).to.equal(true);
    sinon.assert.calledOnce(clearSchedule);
  });
});
