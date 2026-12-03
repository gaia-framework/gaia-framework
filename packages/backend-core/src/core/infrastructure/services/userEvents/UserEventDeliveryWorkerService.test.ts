import { expect } from "chai";
import sinon from "sinon";
import { UserEventDeliveryWorkerService } from "./UserEventDeliveryWorkerService.js";
import { UserEventStoreImpl } from "../../persistence/repositories/user-events/UserEventStoreImpl.js";
import { WinstonLoggerService } from "../logging/WinstonLoggerService.js";
import type { UserEventBus } from "../../../domain/services/user-events/UserEventBus.js";

describe("UserEventDeliveryWorkerService", () => {
  it("publishes pending events and marks them delivered", async () => {
    const userEventStore = sinon.createStubInstance(UserEventStoreImpl);
    const userEventBus = {
      publish: sinon.stub().resolves(),
      subscribe: sinon.stub().resolves(() => {}),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    userEventStore.renewDeliveryLease.resolves(2);
    userEventStore.claimPending.resolves({
      leaseToken: "lease-1",
      events: [
        { id: "event-1", sequence: 1, userId: "user-1" },
        { id: "event-2", sequence: 2, userId: "user-1" },
      ],
    } as any);
    userEventBus.publish.resolves();
    userEventStore.completeDelivery.resolves(1);

    const service = new UserEventDeliveryWorkerService(userEventStore, userEventBus, loggerService);

    const deliveredCount = await service.runCycle("worker-1", 50);

    expect(deliveredCount).to.equal(2);
    sinon.assert.calledTwice(userEventBus.publish);
    sinon.assert.calledTwice(
      userEventStore.completeDelivery,
    );
    sinon.assert.calledWithExactly(
      userEventStore.completeDelivery,
      ["event-1"],
      "lease-1",
      sinon.match.date,
    );
    sinon.assert.calledWithExactly(
      userEventStore.completeDelivery,
      ["event-2"],
      "lease-1",
      sinon.match.date,
    );
  });

  it("renews the delivery lease while a publish is still in flight", async () => {
    const clock = sinon.useFakeTimers();
    const userEventStore = sinon.createStubInstance(UserEventStoreImpl);
    let finishPublish!: () => void;
    const userEventBus = {
      publish: sinon.stub().returns(new Promise<void>(resolve => {
        finishPublish = resolve;
      })),
      subscribe: sinon.stub().resolves(() => {}),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    userEventStore.claimPending.resolves({
      leaseToken: "lease-1",
      events: [{ id: "event-1", sequence: 1, userId: "user-1" }],
    } as any);
    userEventStore.renewDeliveryLease.resolves(1);
    userEventStore.completeDelivery.resolves(1);
    const service = new UserEventDeliveryWorkerService(
      userEventStore,
      userEventBus,
      loggerService,
    );

    const cycle = service.runCycle("worker-1", 50, 3_000);
    await clock.tickAsync(1_000);

    sinon.assert.calledOnceWithExactly(
      userEventStore.renewDeliveryLease,
      ["event-1"],
      "lease-1",
      sinon.match.date,
    );
    finishPublish();
    await cycle;
    clock.restore();
  });

  it("keeps renewing until delivery completion is durably acknowledged", async () => {
    const clock = sinon.useFakeTimers();
    const userEventStore = sinon.createStubInstance(UserEventStoreImpl);
    const userEventBus = {
      publish: sinon.stub().resolves(),
      subscribe: sinon.stub().resolves(() => {}),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    let finishCompletion!: (count: number) => void;
    userEventStore.claimPending.resolves({
      leaseToken: "lease-1",
      events: [{ id: "event-1", sequence: 1, userId: "user-1" }],
    } as any);
    userEventStore.renewDeliveryLease.resolves(1);
    userEventStore.completeDelivery.returns(new Promise<number>(resolve => {
      finishCompletion = resolve;
    }));
    const service = new UserEventDeliveryWorkerService(
      userEventStore,
      userEventBus,
      loggerService,
    );

    const cycle = service.runCycle("worker-1", 50, 3_000);
    await Promise.resolve();
    await Promise.resolve();
    await clock.tickAsync(1_000);

    sinon.assert.calledOnceWithExactly(
      userEventStore.renewDeliveryLease,
      ["event-1"],
      "lease-1",
      sinon.match.date,
    );
    finishCompletion(1);
    expect(await cycle).to.equal(1);
    clock.restore();
  });

  it("stops processing when the delivery lease is lost", async () => {
    const clock = sinon.useFakeTimers();
    const userEventStore = sinon.createStubInstance(UserEventStoreImpl);
    let finishPublish!: () => void;
    const userEventBus = {
      publish: sinon.stub().onFirstCall().returns(new Promise<void>(resolve => {
        finishPublish = resolve;
      })),
      subscribe: sinon.stub().resolves(() => {}),
    } as unknown as sinon.SinonStubbedInstance<UserEventBus>;
    const loggerService = sinon.createStubInstance(WinstonLoggerService);
    userEventStore.claimPending.resolves({
      leaseToken: "lease-1",
      events: [
        { id: "event-1", sequence: 1, userId: "user-1" },
        { id: "event-2", sequence: 2, userId: "user-1" },
      ],
    } as any);
    userEventStore.renewDeliveryLease.resolves(1);
    const service = new UserEventDeliveryWorkerService(
      userEventStore,
      userEventBus,
      loggerService,
    );

    const cycle = service.runCycle("worker-1", 50, 3_000);
    await clock.tickAsync(1_000);
    finishPublish();

    let failure: unknown;
    try {
      await cycle;
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.equal(
      "user_event_delivery_lease_lost",
    );
    sinon.assert.calledOnce(userEventBus.publish);
    sinon.assert.notCalled(userEventStore.completeDelivery);
    clock.restore();
  });
});
