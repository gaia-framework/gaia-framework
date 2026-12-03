import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { TaskDefinitionRepositoryImpl } from "../../../infrastructure/persistence/repositories/tasks/TaskDefinitionRepositoryImpl.js";
import { InMemoryScheduledTaskWakeupScheduler } from "../../../infrastructure/services/tasks/InMemoryScheduledTaskWakeupScheduler.js";
import { ScheduledTaskWakeupService } from "./ScheduledTaskWakeupService.js";

describe("ScheduledTaskWakeupService", () => {
  let taskDefinitionRepository: sinon.SinonStubbedInstance<TaskDefinitionRepositoryImpl>;
  let wakeupScheduler: sinon.SinonStubbedInstance<InMemoryScheduledTaskWakeupScheduler>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let service: ScheduledTaskWakeupService;

  const buildTask = (overrides?: Partial<TaskDefinition>): TaskDefinition => ({
    id: "task-1",
    userId: "user-1",
    triggerType: "schedule",
    executionMode: "message",
    status: "active",
    conversationRoutingPolicy: "reply_to_origin",
    deliveryChannels: ["conversation"],
    schedule: {
      dueAt: new Date("2026-03-25T12:00:00.000Z"),
      timezone: "UTC",
    },
    payload: {
      kind: "message",
      content: [{ type: "text", text: "Reminder" }],
    },
    nextTriggerAt: new Date("2026-03-25T12:00:00.000Z"),
    createdAt: new Date("2026-03-25T11:00:00.000Z"),
    updatedAt: new Date("2026-03-25T11:00:00.000Z"),
    ...overrides,
  });

  beforeEach(() => {
    taskDefinitionRepository = sinon.createStubInstance(TaskDefinitionRepositoryImpl);
    wakeupScheduler = sinon.createStubInstance(InMemoryScheduledTaskWakeupScheduler);
    wakeupScheduler.start.resolves();
    wakeupScheduler.stop.resolves();
    wakeupScheduler.upsertTask.resolves();
    wakeupScheduler.removeTask.resolves();
    configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalNumber.callsFake((path) => {
      if (path === "scheduledTasks.rehydrateBatchSize") {
        return 2;
      }

      return undefined;
    });
    loggerService = sinon.createStubInstance(WinstonLoggerService);

    service = new ScheduledTaskWakeupService(
      taskDefinitionRepository,
      wakeupScheduler,
      configService,
      loggerService,
    );
  });

  afterEach(() => {
    sinon.restore();
  });

  it("schedules active tasks", async () => {
    const task = buildTask();

    await service.scheduleTask(task);

    sinon.assert.calledOnce(wakeupScheduler.upsertTask as sinon.SinonStub);
    sinon.assert.notCalled(wakeupScheduler.removeTask as sinon.SinonStub);
  });

  it("unschedules inactive tasks when asked to schedule them", async () => {
    await service.scheduleTask(buildTask({ status: "paused" }));

    sinon.assert.notCalled(wakeupScheduler.upsertTask as sinon.SinonStub);
    sinon.assert.calledOnce(wakeupScheduler.removeTask as sinon.SinonStub);
  });

  it("rehydrates active tasks in batches", async () => {
    (taskDefinitionRepository.listActiveTasks as sinon.SinonStub)
      .onFirstCall()
      .resolves([buildTask({ id: "task-1" }), buildTask({ id: "task-2" })])
      .onSecondCall()
      .resolves([buildTask({ id: "task-3" })])
      .onThirdCall()
      .resolves([]);

    const scheduledCount = await service.rehydrateActiveTasks();

    expect(scheduledCount).to.equal(3);
    sinon.assert.calledThrice(wakeupScheduler.upsertTask as sinon.SinonStub);
    sinon.assert.calledWith(taskDefinitionRepository.listActiveTasks as sinon.SinonStub, 2, 0);
    sinon.assert.calledWith(taskDefinitionRepository.listActiveTasks as sinon.SinonStub, 2, 2);
  });
});