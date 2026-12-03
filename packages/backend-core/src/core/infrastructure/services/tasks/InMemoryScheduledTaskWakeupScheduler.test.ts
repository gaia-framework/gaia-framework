import { expect } from "chai";
import sinon from "sinon";
import { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";
import { WinstonLoggerService } from "../logging/WinstonLoggerService.js";
import { InMemoryScheduledTaskWakeupScheduler } from "./InMemoryScheduledTaskWakeupScheduler.js";

describe("InMemoryScheduledTaskWakeupScheduler", () => {
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let scheduler: InMemoryScheduledTaskWakeupScheduler;

  const buildTask = (nextTriggerAt: Date, id: string = "task-1"): TaskDefinition => ({
    id,
    userId: "user-1",
    triggerType: "schedule",
    executionMode: "message",
    status: "active",
    conversationRoutingPolicy: "reply_to_origin",
    deliveryChannels: ["conversation"],
    schedule: {
      dueAt: nextTriggerAt,
      timezone: "UTC",
    },
    payload: {
      kind: "message",
      content: [{ type: "text", text: "Reminder" }],
    },
    nextTriggerAt,
    createdAt: new Date("2026-03-25T11:00:00.000Z"),
    updatedAt: new Date("2026-03-25T11:00:00.000Z"),
  });

  beforeEach(() => {
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    scheduler = new InMemoryScheduledTaskWakeupScheduler(loggerService);
  });

  afterEach(async () => {
    await scheduler.stop();
    sinon.restore();
  });

  it("fires wakeups when the timer elapses", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-03-25T12:00:00.000Z"));
    const onWakeup = sinon.stub().resolves();
    await scheduler.start(onWakeup);

    await scheduler.upsertTask(buildTask(new Date("2026-03-25T12:00:05.000Z")));
    await clock.tickAsync(5_000);

    sinon.assert.calledOnce(onWakeup);
    expect(onWakeup.firstCall.args[0].taskId).to.equal("task-1");
    clock.restore();
  });

  it("replaces existing timers when a task is rescheduled", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-03-25T12:00:00.000Z"));
    const onWakeup = sinon.stub().resolves();
    await scheduler.start(onWakeup);

    await scheduler.upsertTask(buildTask(new Date("2026-03-25T12:00:10.000Z")));
    await scheduler.upsertTask(buildTask(new Date("2026-03-25T12:00:20.000Z")));
    await clock.tickAsync(10_000);
    sinon.assert.notCalled(onWakeup);

    await clock.tickAsync(10_000);
    sinon.assert.calledOnce(onWakeup);
    clock.restore();
  });

  it("uses the earliest active task as the single armed wakeup", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-03-25T12:00:00.000Z"));
    const onWakeup = sinon.stub().resolves();
    await scheduler.start(onWakeup);

    await scheduler.upsertTask(buildTask(new Date("2026-03-25T12:00:20.000Z"), "task-late"));
    await scheduler.upsertTask(buildTask(new Date("2026-03-25T12:00:05.000Z"), "task-early"));

    await clock.tickAsync(5_000);
    sinon.assert.calledOnce(onWakeup);
    expect(onWakeup.firstCall.args[0].taskId).to.equal("task-early");

    await clock.tickAsync(15_000);
    sinon.assert.calledTwice(onWakeup);
    expect(onWakeup.secondCall.args[0].taskId).to.equal("task-late");
    clock.restore();
  });

  it("removes timers before they fire", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-03-25T12:00:00.000Z"));
    const onWakeup = sinon.stub().resolves();
    await scheduler.start(onWakeup);

    await scheduler.upsertTask(buildTask(new Date("2026-03-25T12:00:05.000Z")));
    await scheduler.removeTask("task-1");
    await clock.tickAsync(5_000);

    sinon.assert.notCalled(onWakeup);
    clock.restore();
  });
});