import { expect } from "chai";
import sinon from "sinon";
import { RedisClientManager } from "../../../../../shared/cache/redis/RedisClientManager.js";
import { RedisClientManagerImpl } from "../../../../../infrastructure/cache/RedisClientManagerImpl.js";
import { RedisRunLiveEventBuffer } from "./RedisRunLiveEventBuffer.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";

describe("RedisRunLiveEventBuffer", () => {
  let redisClientManager: sinon.SinonStubbedInstance<RedisClientManager>;
  let redisMock: any;
  let buffer: RedisRunLiveEventBuffer;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;

  beforeEach(() => {
    redisClientManager = sinon.createStubInstance(RedisClientManagerImpl);
    redisMock = {
      zAdd: sinon.stub().resolves(1),
      zRangeByScore: sinon.stub().resolves([]),
      zRemRangeByScore: sinon.stub().resolves(1),
      expire: sinon.stub().resolves(true),
      del: sinon.stub().resolves(1),
    };
    redisClientManager.getClient.returns(redisMock);
    loggerService = {
      warn: sinon.stub(),
      info: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    buffer = new RedisRunLiveEventBuffer(redisClientManager, loggerService);
  });

  afterEach(() => {
    sinon.restore();
  });

  it("stores and lists live events from Redis", async () => {
    const createdAt = new Date("2026-04-13T12:00:00.000Z");
    const event = {
      id: "event-1",
      runId: "run-1",
      sequence: 7,
      type: "message.delta",
      payload: { delta: "hello" },
      createdAt,
    };
    redisMock.zRangeByScore.resolves([JSON.stringify(event)]);

    await buffer.add(event as any);
    const listed = await buffer.list("run-1", 6);

    sinon.assert.calledOnceWithExactly(redisMock.zAdd, "gaia:runs:live-events:run-1", [{
      score: 7,
      value: JSON.stringify(event),
    }]);
    sinon.assert.calledWithExactly(redisMock.expire, "gaia:runs:live-events:run-1", 86400);
    sinon.assert.calledOnceWithExactly(redisMock.zRangeByScore, "gaia:runs:live-events:run-1", "(6", "+inf");
    expect(listed).to.have.length(1);
    expect(listed[0].sequence).to.equal(7);
    expect(listed[0].createdAt).to.be.instanceOf(Date);
    expect(listed[0].createdAt.toISOString()).to.equal(createdAt.toISOString());
  });

  it("does not acknowledge an add before Redis stores the event", async () => {
    let resolveMirror: (() => void) | undefined;
    redisMock.zAdd.returns(new Promise((resolve) => {
      resolveMirror = () => resolve(1);
    }));

    let settled = false;
    const adding = buffer.add({
      id: "event-2",
      runId: "run-1",
      sequence: 8,
      type: "message.delta",
      payload: { delta: "fast" },
      createdAt: new Date("2026-04-13T12:01:00.000Z"),
    } as any).then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).to.equal(false);

    resolveMirror?.();
    await adding;
    expect(settled).to.equal(true);
  });

  it("fails closed when Redis cannot provide cross-pod replay state", async () => {
    redisMock.zRangeByScore.rejects(new Error("redis unavailable"));

    await expect(buffer.list("run-1", 7)).to.be.rejectedWith(
      "Run live event buffer is unavailable",
    );
    sinon.assert.calledWithMatch(loggerService.warn, sinon.match.string, {
      operation: "list",
      runId: "run-1",
      category: "Error",
    });
  });

  it("acknowledges persisted events and clears Redis state", async () => {
    await buffer.acknowledgePersisted("run-1", 12);
    await buffer.clear("run-1");

    sinon.assert.calledOnceWithExactly(redisMock.zRemRangeByScore, "gaia:runs:live-events:run-1", "-inf", 12);
    sinon.assert.calledOnceWithExactly(redisMock.del, "gaia:runs:live-events:run-1");
  });
});
