import { expect } from "chai";
import sinon from "sinon";
import { WinstonLoggerService } from "../../services/logging/WinstonLoggerService.js";
import { RedisRunEventBus } from "./RedisRunEventBus.js";
import { ConfigService } from "@gaia-framework/config";

describe("RedisRunEventBus", () => {
  const createDeferred = <T>() => {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    return { promise, resolve, reject };
  };

  it("dispatches to same-process listeners before the Redis publish completes", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const configService = sinon.createStubInstance(ConfigService);
    configService.getBoolean.returns(false);
    const publishDeferred = createDeferred<number>();

    const subscriberClient = {
      isOpen: true,
      connect: sinon.stub().resolves(),
      subscribe: sinon.stub().resolves(),
      unsubscribe: sinon.stub().resolves(),
      quit: sinon.stub().resolves(),
      destroy: sinon.stub(),
      on: sinon.stub(),
    };

    const redisClient = {
      publish: sinon.stub().returns(publishDeferred.promise),
      duplicate: sinon.stub().returns(subscriberClient),
    };

    const redisClientManager = {
      isConnected: () => true,
      getClient: () => redisClient,
    } as any;
    const streamObservabilityRecorder = {
      observe: sinon.stub(),
      complete: sinon.stub(),
      flush: sinon.stub(),
      stop: sinon.stub().resolves(),
    };

    const bus = new RedisRunEventBus(
      configService,
      redisClientManager,
      loggerService,
      streamObservabilityRecorder as any,
    );
    const listener = sinon.stub();

    await bus.subscribe("run-1", listener);
    loggerService.debug.resetHistory();

    const publishPromise = bus.publish({
      id: "event-1",
      runId: "run-1",
      sequence: 1,
      type: "message.delta",
      payload: { delta: "Hel" },
      createdAt: new Date("2026-04-13T00:00:00.000Z"),
    });

    sinon.assert.calledOnce(listener);

    publishDeferred.resolve(1);
    await publishPromise;
    sinon.assert.notCalled(loggerService.debug);
    sinon.assert.calledTwice(streamObservabilityRecorder.observe);
    expect(streamObservabilityRecorder.observe.firstCall.args[0]).to.include({
      stage: "event_bus_dispatch",
      transport: "redis",
      source: "local",
    });
    expect(streamObservabilityRecorder.observe.secondCall.args[0]).to.include({
      stage: "event_bus_publish",
      transport: "redis",
      source: "local",
    });
  });

  it("does not dispatch the same event twice when Redis echoes a self-origin publish", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const configService = sinon.createStubInstance(ConfigService);
    configService.getBoolean.returns(false);
    let subscriptionHandler: ((message: string) => void) | undefined;

    const subscriberClient = {
      isOpen: true,
      connect: sinon.stub().resolves(),
      subscribe: sinon.stub().callsFake(async (_channel: string, handler: (message: string) => void) => {
        subscriptionHandler = handler;
      }),
      unsubscribe: sinon.stub().resolves(),
      quit: sinon.stub().resolves(),
      destroy: sinon.stub(),
      on: sinon.stub(),
    };

    const redisClient = {
      publish: sinon.stub().resolves(1),
      duplicate: sinon.stub().returns(subscriberClient),
    };

    const redisClientManager = {
      isConnected: () => true,
      getClient: () => redisClient,
    } as any;

    const bus = new RedisRunEventBus(configService, redisClientManager, loggerService);
    const listener = sinon.stub();

    await bus.subscribe("run-1", listener);

    const event = {
      id: "event-1",
      runId: "run-1",
      sequence: 1,
      type: "message.delta",
      payload: { delta: "Hel" },
      createdAt: new Date("2026-04-13T00:00:00.000Z"),
    };

    await bus.publish(event);
    sinon.assert.calledOnce(listener);

    const serializedPayload = redisClient.publish.getCall(0).args[1] as string;
    subscriptionHandler?.(serializedPayload);

    sinon.assert.calledOnce(listener);

    const parsedPayload = JSON.parse(serializedPayload);
    parsedPayload.sourceInstanceId = "different-instance";
    subscriptionHandler?.(JSON.stringify(parsedPayload));

    sinon.assert.calledTwice(listener);
    expect(listener.secondCall.args[0]).to.deep.include({
      runId: "run-1",
      sequence: 1,
      type: "message.delta",
    });
  });

  it("drains subscription setup and closes the duplicate subscriber once", async () => {
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    const configService = sinon.createStubInstance(ConfigService);
    configService.getBoolean.returns(false);
    const subscribed = createDeferred<void>();
    const subscriberClient = {
      isOpen: true,
      connect: sinon.stub().resolves(),
      subscribe: sinon.stub().returns(subscribed.promise),
      unsubscribe: sinon.stub().resolves(),
      quit: sinon.stub().resolves(),
      destroy: sinon.stub(),
      on: sinon.stub(),
    };
    const redisClient = {
      publish: sinon.stub().resolves(1),
      duplicate: sinon.stub().returns(subscriberClient),
    };
    const redisClientManager = {
      isConnected: () => true,
      getClient: () => redisClient,
    } as any;
    const bus = new RedisRunEventBus(configService, redisClientManager, loggerService);

    const subscribePromise = bus.subscribe("run-1", sinon.stub());
    const stopPromise = bus.stop();
    await Promise.resolve();
    sinon.assert.notCalled(subscriberClient.quit);

    subscribed.resolve();
    await Promise.all([subscribePromise, stopPromise]);
    await bus.stop();

    sinon.assert.calledOnce(subscriberClient.unsubscribe);
    sinon.assert.calledOnce(subscriberClient.quit);
    sinon.assert.notCalled(subscriberClient.destroy);
  });
});
