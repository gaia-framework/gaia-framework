import { expect } from "chai";
import sinon from "sinon";
import type { WorkerHostHandle } from "../../shared/runtime/workers/WorkerHostHandle.js";
import { startWorkerHosts, stopWorkerHosts } from "./gaiaBackendLifecycle.js";

describe("gaiaBackendLifecycle worker startup", () => {
  it("stops successfully started hosts in reverse order when a later host fails", async () => {
    const stopped: string[] = [];
    const host = (name: string): WorkerHostHandle => ({
      async stop() {
        stopped.push(name);
      },
    });

    let failure: unknown;
    try {
      await startWorkerHosts([
        async () => host("first"),
        async () => host("second"),
        async () => { throw new Error("startup failed"); },
      ]);
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal("startup failed");
    expect(stopped).to.deep.equal(["second", "first"]);
  });

  it("settles every rollback stop even when one host cleanup fails", async () => {
    const stopped = sinon.spy();
    await expectFailure(startWorkerHosts([
      async () => ({ stop: async () => { throw new Error("cleanup failed"); } }),
      async () => ({ stop: async () => { stopped(); } }),
      async () => { throw new Error("startup failed"); },
    ]));
    sinon.assert.calledOnce(stopped);
  });

  it("waits for each reverse-order stop before starting the next cleanup", async () => {
    const order: string[] = [];
    let observeSecondStart!: () => void;
    const secondStarted = new Promise<void>(resolve => { observeSecondStart = resolve; });
    let releaseSecond!: () => void;
    const secondStopped = new Promise<void>(resolve => { releaseSecond = resolve; });
    const operation = startWorkerHosts([
      async () => ({ stop: async () => { order.push("first"); } }),
      async () => ({
        stop: async () => {
          order.push("second-start");
          observeSecondStart();
          await secondStopped;
          order.push("second-end");
        },
      }),
      async () => { throw new Error("startup failed"); },
    ]);

    await secondStarted;
    expect(order).to.deep.equal(["second-start"]);
    releaseSecond();
    await expectFailure(operation);
    expect(order).to.deep.equal(["second-start", "second-end", "first"]);
  });

  it("stops all initialized hosts in reverse order when later backend setup fails", async () => {
    const stopped: string[] = [];
    await stopWorkerHosts([
      { stop: async () => { stopped.push("first"); } },
      { stop: async () => { throw new Error("cleanup failed"); } },
      { stop: async () => { stopped.push("third"); } },
    ]);

    expect(stopped).to.deep.equal(["third", "first"]);
  });
});

async function expectFailure(operation: Promise<unknown>): Promise<void> {
  try {
    await operation;
    throw new Error("Expected operation to fail");
  } catch (error) {
    expect((error as Error).message).to.equal("startup failed");
  }
}
