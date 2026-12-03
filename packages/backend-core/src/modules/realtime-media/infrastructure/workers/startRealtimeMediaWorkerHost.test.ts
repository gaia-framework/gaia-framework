import { expect } from "chai";
import { rejects } from "node:assert/strict";
import sinon from "sinon";
import { createRealtimeMediaWorkerHostStarter } from "./startRealtimeMediaWorkerHost.js";

function workerConfig(options: { distributed?: boolean; leaseSeconds?: number } = {}) {
  return {
    getOptionalBoolean: sinon.stub().callsFake((key: string) => key === "realtimeMedia.enabled" ? true : undefined),
    getOptionalNumber: sinon.stub().callsFake((key: string) => key === "realtimeMedia.sessionLeaseSeconds" ? (options.leaseSeconds ?? 60) : undefined),
    getOptionalString: sinon.stub().returns(undefined),
    getString: sinon.stub().callsFake((key: string) => {
      if (key === "runtime.deploymentMode") return options.distributed ? "distributed" : "standalone";
      if (key === "runtime.processRole") return "worker";
      return "";
    }),
  } as never;
}

describe("startRealtimeMediaWorkerHost", () => {
  it("keeps lease maintenance independent from blocked background work", async () => {
    let scheduledSweep: (() => void) | undefined;
    let resolveBackground: (() => void) | undefined;
    let intervalMs: number | undefined;
    const maintainSessionLeases = sinon.stub().resolves({ renewed: 0, expired: 0 });
    const maintainBackgroundWork = sinon.stub().returns(new Promise(resolve => {
      resolveBackground = () => resolve({ recordingsExpired: 0, finalized: 0, providerCleanups: 0, analyses: { started: 0, completed: 0, failed: 0 } });
    }));
    const clear = sinon.stub();
    const start = createRealtimeMediaWorkerHostStarter({
      getConfig: () => workerConfig(),
      getLogger: () => ({ debug: sinon.stub(), warn: sinon.stub() }) as never,
      getService: () => ({ maintainSessionLeases, maintainBackgroundWork }) as never,
      schedule: (callback, configuredIntervalMs) => {
        scheduledSweep = callback;
        intervalMs = configuredIntervalMs;
        return 1 as never;
      },
      clear,
    });

    const host = await start();
    await new Promise(resolve => setImmediate(resolve));
    scheduledSweep?.();
    await new Promise(resolve => setImmediate(resolve));

    expect(intervalMs).to.equal(10_000);
    sinon.assert.calledTwice(maintainSessionLeases);
    sinon.assert.calledOnce(maintainBackgroundWork);

    resolveBackground?.();
    await host!.stop();
    sinon.assert.calledOnce(clear);
  });

  it("uses a sub-lease cadence for short configured leases", async () => {
    let intervalMs: number | undefined;
    const start = createRealtimeMediaWorkerHostStarter({
      getConfig: () => workerConfig({ leaseSeconds: 10 }),
      getLogger: () => ({ debug: sinon.stub(), warn: sinon.stub() }) as never,
      getService: () => ({
        maintainSessionLeases: sinon.stub().resolves({ renewed: 0, expired: 0 }),
        maintainBackgroundWork: sinon.stub().resolves({ recordingsExpired: 0, finalized: 0, providerCleanups: 0, analyses: { started: 0, completed: 0, failed: 0 } }),
      }) as never,
      schedule: (_callback, configuredIntervalMs) => {
        intervalMs = configuredIntervalMs;
        return 1 as never;
      },
      clear: sinon.stub(),
    });

    const host = await start();
    await Promise.resolve();
    expect(intervalMs).to.equal(2_500);
    await host!.stop();
  });

  it("requires Redis coordination for distributed workers", async () => {
    const start = createRealtimeMediaWorkerHostStarter({
      getConfig: () => workerConfig({ distributed: true }),
      getLogger: () => ({ debug: sinon.stub(), warn: sinon.stub() }) as never,
      getService: () => ({}) as never,
      getRedisClientManager: () => undefined,
      schedule: sinon.stub() as never,
      clear: sinon.stub(),
    });

    await rejects(start(), /Distributed realtime-media maintenance requires an active Redis-backed lock/);
  });

  it("runs each distributed background sweep on only one worker", async () => {
    const held = new Map<string, string>();
    const redis = {
      set: sinon.stub().callsFake(async (key: string, token: string) => {
        if (held.has(key)) return null;
        held.set(key, token);
        return "OK";
      }),
      eval: sinon.stub().callsFake(async (_script: string, input: { keys: string[]; arguments: string[] }) => {
        const [key] = input.keys;
        if (held.get(key) !== input.arguments[0]) return 0;
        held.delete(key);
        return 1;
      }),
    };
    const manager = { isConnected: () => true, getClient: () => redis } as never;
    let finishBackground: (() => void) | undefined;
    const firstBackground = sinon.stub().returns(new Promise(resolve => {
      finishBackground = () => resolve({ recordingsExpired: 0, finalized: 1, providerCleanups: 0, analyses: { started: 0, completed: 0, failed: 0 } });
    }));
    const secondBackground = sinon.stub().resolves({ recordingsExpired: 0, finalized: 0, providerCleanups: 0, analyses: { started: 0, completed: 0, failed: 0 } });
    const create = (maintainBackgroundWork: sinon.SinonStub) => createRealtimeMediaWorkerHostStarter({
      getConfig: () => workerConfig({ distributed: true }),
      getLogger: () => ({ debug: sinon.stub(), warn: sinon.stub(), error: sinon.stub() }) as never,
      getService: () => ({
        maintainSessionLeases: sinon.stub().resolves({ renewed: 0, expired: 0 }),
        maintainBackgroundWork,
      }) as never,
      getRedisClientManager: () => manager,
      schedule: sinon.stub().returns(1) as never,
      clear: sinon.stub(),
    });

    const first = await create(firstBackground)();
    await new Promise(resolve => setImmediate(resolve));
    const second = await create(secondBackground)();
    await new Promise(resolve => setImmediate(resolve));

    sinon.assert.calledOnce(firstBackground);
    sinon.assert.notCalled(secondBackground);
    finishBackground?.();
    await Promise.all([first!.stop(), second!.stop()]);
  });
});
