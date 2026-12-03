import { expect } from "chai";
import sinon from "sinon";
import type { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import type { RedisConnection } from "../../../shared/cache/redis/RedisClientManager.js";
import { RedisMaintenanceTaskLock } from "./RedisMaintenanceTaskLock.js";

describe("RedisMaintenanceTaskLock", () => {
  const logger: LoggerService = {
    debug: sinon.stub(),
    error: sinon.stub(),
    info: sinon.stub(),
    warn: sinon.stub(),
  };

  afterEach(() => {
    sinon.restore();
  });

  it("renews ownership while a task runs and releases with the same token", async () => {
    const clock = sinon.useFakeTimers();
    const set = sinon.stub().resolves("OK");
    const evaluate = sinon.stub().resolves(1);
    const lock = new RedisMaintenanceTaskLock(
      { set, eval: evaluate } as unknown as RedisConnection,
      "gaia:test:maintenance",
      900,
      logger,
    );
    let completeTask: (() => void) | undefined;

    const resultPromise = lock.runWithLock("retention", async signal => {
      expect(signal.aborted).to.equal(false);
      await new Promise<void>(resolve => {
        completeTask = resolve;
      });
      return "complete";
    });

    await clock.tickAsync(300);
    sinon.assert.calledWith(
      evaluate,
      sinon.match("pexpire"),
      sinon.match({
        keys: ["gaia:test:maintenance:retention"],
        arguments: sinon.match.array,
      }),
    );
    completeTask?.();
    expect(await resultPromise).to.deep.equal({
      acquired: true,
      result: "complete",
    });
    expect(evaluate.lastCall.args[0]).to.contain("del");
  });

  it("aborts the task when lock renewal can no longer confirm ownership", async () => {
    const clock = sinon.useFakeTimers();
    const set = sinon.stub().resolves("OK");
    const evaluate = sinon.stub();
    evaluate.onFirstCall().resolves(0);
    evaluate.onSecondCall().resolves(0);
    const lock = new RedisMaintenanceTaskLock(
      { set, eval: evaluate } as unknown as RedisConnection,
      "gaia:test:maintenance",
      900,
      logger,
    );

    const resultPromise = lock.runWithLock("retention", signal =>
      new Promise<string>(resolve => {
        signal.addEventListener("abort", () => resolve("aborted"), {
          once: true,
        });
      }),
    );

    await clock.tickAsync(300);
    expect(await resultPromise).to.deep.equal({
      acquired: true,
      result: "aborted",
    });
  });
});
