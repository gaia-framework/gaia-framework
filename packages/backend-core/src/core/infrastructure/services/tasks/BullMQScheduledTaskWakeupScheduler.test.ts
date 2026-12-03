import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";
import { WinstonLoggerService } from "../logging/WinstonLoggerService.js";
import { BullMQScheduledTaskWakeupScheduler } from "./BullMQScheduledTaskWakeupScheduler.js";

describe("BullMQScheduledTaskWakeupScheduler", () => {
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let queueStub: {
    add: sinon.SinonStub;
    getJob: sinon.SinonStub;
    close: sinon.SinonStub;
  };
  let workerStub: {
    close: sinon.SinonStub;
  };

  const buildTask = (): TaskDefinition => ({
    id: "task-1",
    userId: "user-1",
    triggerType: "schedule",
    executionMode: "message",
    status: "active",
    conversationRoutingPolicy: "reply_to_origin",
    deliveryChannels: ["conversation"],
    schedule: {
      dueAt: new Date("2026-03-25T12:00:05.000Z"),
      timezone: "UTC",
    },
    payload: {
      kind: "message",
      content: [{ type: "text", text: "Reminder" }],
    },
    nextTriggerAt: new Date("2026-03-25T12:00:05.000Z"),
    createdAt: new Date("2026-03-25T11:00:00.000Z"),
    updatedAt: new Date("2026-03-25T11:00:00.000Z"),
  });

  beforeEach(() => {
    configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalString.callsFake((path) => {
      if (path === "scheduledTasks.bullmq.queueName") {
        return "scheduled-task-wakeups";
      }

      if (path === "scheduledTasks.bullmq.prefix") {
        return "bull:{scheduled-task-wakeups}";
      }

      if (path === "cache.redis.password" || path === "cache.redis.servername") {
        return undefined;
      }

      return undefined;
    });
    configService.getOptionalNumber.callsFake((path) => {
      if (path === "scheduledTasks.bullmq.removeOnComplete") {
        return 10;
      }
      if (path === "scheduledTasks.bullmq.removeOnFail") {
        return 20;
      }
      if (path === "scheduledTasks.bullmq.workerConcurrency") {
        return 3;
      }
      return undefined;
    });
    configService.getString.callsFake((path) => {
      if (path === "cache.redis.url") {
        return "redis://localhost:6379";
      }
      if (path === "cache.redis.mode") {
        return "standalone";
      }

      return "";
    });

    loggerService = sinon.createStubInstance(WinstonLoggerService);
    queueStub = {
      add: sinon.stub().resolves({ id: "task-1" }),
      getJob: sinon.stub().resolves(null),
      close: sinon.stub().resolves(),
    };
    workerStub = {
      close: sinon.stub().resolves(),
    };
  });

  afterEach(() => {
    sinon.restore();
  });

  it("adds delayed jobs with the task id as job id", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-03-25T12:00:00.000Z"));
    const scheduler = new BullMQScheduledTaskWakeupScheduler(
      configService,
      loggerService,
      () => queueStub as any,
      () => workerStub as any,
    );

    await scheduler.upsertTask(buildTask());

    sinon.assert.calledOnce(queueStub.add);
    expect(queueStub.add.firstCall.args[2]).to.deep.include({
      jobId: "task-1",
      delay: 5_000,
    });
    clock.restore();
  });

  it("removes existing jobs before rescheduling", async () => {
    const existingJob = {
      remove: sinon.stub().resolves(),
    };
    queueStub.getJob.resolves(existingJob);
    const scheduler = new BullMQScheduledTaskWakeupScheduler(
      configService,
      loggerService,
      () => queueStub as any,
      () => workerStub as any,
    );

    await scheduler.upsertTask(buildTask());

    sinon.assert.calledOnce(existingJob.remove);
    sinon.assert.calledOnce(queueStub.add);
  });

  it("starts a worker and forwards wakeups", async () => {
    let capturedHandler: ((trigger: { taskId?: string }) => Promise<void>) | undefined;
    const scheduler = new BullMQScheduledTaskWakeupScheduler(
      configService,
      loggerService,
      () => queueStub as any,
      (handler) => {
        capturedHandler = handler as any;
        return workerStub as any;
      },
    );
    const onWakeup = sinon.stub().resolves();

    await scheduler.start(onWakeup);
    await capturedHandler?.({ taskId: "task-1" });

    sinon.assert.calledOnce(onWakeup);
  });
});