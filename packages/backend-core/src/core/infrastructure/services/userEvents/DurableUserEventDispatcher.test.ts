import { expect } from "chai";
import sinon from "sinon";
import { DurableUserEventDispatcher } from "./DurableUserEventDispatcher.js";
import { UserEventStoreImpl } from "../../persistence/repositories/user-events/UserEventStoreImpl.js";
import { WinstonLoggerService } from "../logging/WinstonLoggerService.js";
import type { UserEventBus } from "../../../domain/services/user-events/UserEventBus.js";
import { ConfigService } from "@gaia-framework/config";

function createConfigService(claimLeaseDurationMs = 30_000) {
  const configService = sinon.createStubInstance(ConfigService);
  configService.getOptionalNumber
    .withArgs("userEvents.claimLeaseDurationMs")
    .returns(claimLeaseDurationMs);
  return configService;
}

describe("DurableUserEventDispatcher", () => {
  it("reports durable dispatch mode", () => {
    const userEventStore = sinon.createStubInstance(UserEventStoreImpl);
    const userEventBus = {
      publish: sinon.stub().resolves(),
      subscribe: sinon.stub().resolves(() => {}),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);

    const dispatcher = new DurableUserEventDispatcher(
      userEventStore,
      userEventBus,
      loggerService,
      createConfigService(),
    );

    expect(dispatcher.getDispatchMode()).to.equal("durable");
  });

  it("appends and awaits publish by default", async () => {
    const userEventStore = sinon.createStubInstance(UserEventStoreImpl);
    const userEventBus = {
      publish: sinon.stub().resolves(),
      subscribe: sinon.stub().resolves(() => {}),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    userEventStore.append.resolves({
      id: "event-1",
      userId: "user-1",
      sequence: 7,
      family: "conversation",
    } as any);
    userEventBus.publish.resolves();
    userEventStore.claimById.resolves({
      leaseToken: "lease-1",
      events: [{ id: "event-1" }],
    } as any);
    userEventStore.renewDeliveryLease.resolves(1);
    userEventStore.completeDelivery.resolves(1);

    const dispatcher = new DurableUserEventDispatcher(
      userEventStore,
      userEventBus,
      loggerService,
      createConfigService(45_000),
    );

    await dispatcher.dispatch({
      id: "event-1",
      userId: "user-1",
      family: "conversation",
      type: "conversation.metadata.updated",
      aggregateType: "conversation",
      aggregateId: "conversation-1",
      payloadVersion: 1,
      payload: { conversationId: "conversation-1", reason: "activity" },
      occurredAt: new Date("2026-04-21T12:00:00.000Z"),
      createdAt: new Date("2026-04-21T12:00:00.000Z"),
    });

    sinon.assert.calledOnce(userEventStore.append);
    sinon.assert.calledOnce(userEventBus.publish);
    sinon.assert.calledOnceWithMatch(userEventStore.claimById, {
      leaseDurationMs: 45_000,
    });
    sinon.assert.calledOnceWithExactly(
      userEventStore.completeDelivery,
      ["event-1"],
      "lease-1",
      sinon.match.date,
    );
  });

  it("keeps renewing until immediate delivery is durably acknowledged", async () => {
    const clock = sinon.useFakeTimers();
    const userEventStore = sinon.createStubInstance(UserEventStoreImpl);
    const userEventBus = {
      publish: sinon.stub().resolves(),
      subscribe: sinon.stub().resolves(() => {}),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    let finishCompletion!: (count: number) => void;
    userEventStore.append.resolves({
      id: "event-1",
      userId: "user-1",
      sequence: 7,
      family: "conversation",
    } as any);
    userEventStore.claimById.resolves({
      leaseToken: "lease-1",
      events: [{ id: "event-1" }],
    } as any);
    userEventStore.renewDeliveryLease.resolves(1);
    userEventStore.completeDelivery.returns(new Promise<number>(resolve => {
      finishCompletion = resolve;
    }));
    const dispatcher = new DurableUserEventDispatcher(
      userEventStore,
      userEventBus,
      loggerService,
      createConfigService(),
    );

    const dispatch = dispatcher.dispatch({
      id: "event-1",
      userId: "user-1",
      family: "conversation",
      type: "conversation.metadata.updated",
      aggregateType: "conversation",
      aggregateId: "conversation-1",
      payloadVersion: 1,
      payload: { conversationId: "conversation-1", reason: "activity" },
      occurredAt: new Date("2026-04-21T12:00:00.000Z"),
      createdAt: new Date("2026-04-21T12:00:00.000Z"),
    });
    await Promise.resolve();
    await Promise.resolve();
    await clock.tickAsync(10_000);

    sinon.assert.calledOnceWithExactly(
      userEventStore.renewDeliveryLease,
      ["event-1"],
      "lease-1",
      sinon.match.date,
    );
    finishCompletion(1);
    await dispatch;
    clock.restore();
  });

  it("returns after append when delivery is enqueued in the background", async () => {
    const userEventStore = sinon.createStubInstance(UserEventStoreImpl);
    const userEventBus = {
      publish: sinon.stub(),
      subscribe: sinon.stub().resolves(() => {}),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    userEventStore.append.resolves({
      id: "event-1",
      userId: "user-1",
      sequence: 7,
      family: "conversation",
    } as any);
    userEventStore.renewDeliveryLease.resolves(1);
    userEventStore.claimById.resolves({
      leaseToken: "lease-1",
      events: [{ id: "event-1" }],
    } as any);

    let releasePublish!: () => void;
    (userEventBus.publish as sinon.SinonStub).callsFake(async () => {
      await new Promise<void>((resolve) => {
        releasePublish = resolve;
      });
    });
    userEventStore.completeDelivery.resolves(1);

    const dispatcher = new DurableUserEventDispatcher(
      userEventStore,
      userEventBus,
      loggerService,
      createConfigService(),
    );

    await dispatcher.dispatch({
      id: "event-1",
      userId: "user-1",
      family: "conversation",
      type: "conversation.metadata.updated",
      aggregateType: "conversation",
      aggregateId: "conversation-1",
      payloadVersion: 1,
      payload: { conversationId: "conversation-1", reason: "activity" },
      occurredAt: new Date("2026-04-21T12:00:00.000Z"),
      createdAt: new Date("2026-04-21T12:00:00.000Z"),
    }, {
      awaitDelivery: false,
    });

    sinon.assert.calledOnce(userEventStore.append);
    sinon.assert.calledOnce(userEventBus.publish);
    sinon.assert.notCalled(userEventStore.completeDelivery);

    releasePublish();
    await new Promise(resolve => setImmediate(resolve));

    sinon.assert.calledOnceWithExactly(
      userEventStore.completeDelivery,
      ["event-1"],
      "lease-1",
      sinon.match.date,
    );
    expect(loggerService.warn.called).to.equal(false);
  });

  it("leaves a claimed event recoverable when publish and defer both fail", async () => {
    const userEventStore = sinon.createStubInstance(UserEventStoreImpl);
    const userEventBus = {
      publish: sinon.stub().rejects(new Error("transport unavailable")),
      subscribe: sinon.stub().resolves(() => {}),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    userEventStore.append.resolves({
      id: "event-1",
      userId: "user-1",
      sequence: 7,
      family: "conversation",
    } as any);
    userEventStore.claimById.resolves({
      leaseToken: "lease-1",
      events: [{ id: "event-1" }],
    } as any);
    userEventStore.renewDeliveryLease.resolves(1);
    userEventStore.deferDelivery.rejects(new Error("database unavailable"));

    const dispatcher = new DurableUserEventDispatcher(
      userEventStore,
      userEventBus,
      loggerService,
      createConfigService(),
    );

    await dispatcher.dispatch({
      id: "event-1",
      userId: "user-1",
      family: "conversation",
      type: "conversation.metadata.updated",
      aggregateType: "conversation",
      aggregateId: "conversation-1",
      payloadVersion: 1,
      payload: { conversationId: "conversation-1", reason: "activity" },
      occurredAt: new Date("2026-04-21T12:00:00.000Z"),
      createdAt: new Date("2026-04-21T12:00:00.000Z"),
    });

    sinon.assert.calledOnce(userEventStore.deferDelivery);
    sinon.assert.calledOnce(loggerService.warn);
    sinon.assert.notCalled(userEventStore.completeDelivery);
  });

  for (const awaitDelivery of [true, false]) {
    it(`keeps an appended event recoverable when immediate claiming fails with awaitDelivery=${awaitDelivery}`, async () => {
      const userEventStore = sinon.createStubInstance(UserEventStoreImpl);
      const userEventBus = {
        publish: sinon.stub().resolves(),
        subscribe: sinon.stub().resolves(() => {}),
      } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
      const loggerService = sinon.createStubInstance(WinstonLoggerService);
      userEventStore.append.resolves({
        id: "event-1",
        userId: "user-1",
        sequence: 7,
        family: "conversation",
      } as any);
      userEventStore.claimById.rejects(new Error("database unavailable"));
      const dispatcher = new DurableUserEventDispatcher(
        userEventStore,
        userEventBus,
        loggerService,
        createConfigService(),
      );

      await dispatcher.dispatch({
        id: "event-1",
        userId: "user-1",
        family: "conversation",
        type: "conversation.metadata.updated",
        aggregateType: "conversation",
        aggregateId: "conversation-1",
        payloadVersion: 1,
        payload: { conversationId: "conversation-1", reason: "activity" },
        occurredAt: new Date("2026-04-21T12:00:00.000Z"),
        createdAt: new Date("2026-04-21T12:00:00.000Z"),
      }, { awaitDelivery });
      if (!awaitDelivery) {
        await new Promise(resolve => setImmediate(resolve));
      }

      sinon.assert.calledOnce(userEventStore.append);
      sinon.assert.notCalled(userEventBus.publish);
      sinon.assert.calledOnce(loggerService.warn);
    });
  }
});
