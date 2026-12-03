import { expect } from "chai";
import sinon from "sinon";
import { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";
import { TaskDefinitionRepositoryImpl } from "../../../infrastructure/persistence/repositories/tasks/TaskDefinitionRepositoryImpl.js";
import { TaskProcessingLeaseRepositoryImpl } from "../../../infrastructure/persistence/repositories/tasks/TaskProcessingLeaseRepositoryImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { ScheduledTaskProcessor } from "./ScheduledTaskProcessor.js";
import { TaskScheduleService } from "./TaskScheduleService.js";
import { ScheduledTaskWorkerService } from "./ScheduledTaskWorkerService.js";

describe("ScheduledTaskWorkerService", () => {
  let taskDefinitionRepository: sinon.SinonStubbedInstance<TaskDefinitionRepositoryImpl>;
  let taskProcessingLeaseRepository: sinon.SinonStubbedInstance<TaskProcessingLeaseRepositoryImpl>;
  let scheduledTaskProcessor: sinon.SinonStubbedInstance<ScheduledTaskProcessor>;
  let taskScheduleService: sinon.SinonStubbedInstance<TaskScheduleService>;
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let service: ScheduledTaskWorkerService;

  const buildTask = (): TaskDefinition => ({
    id: "task-1",
    userId: "user-1",
    triggerType: "schedule",
    executionMode: "message",
    status: "active",
    originConversationId: "conv-1",
    conversationRoutingPolicy: "reply_to_origin",
    deliveryChannels: ["conversation", "websocket"],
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
  });

  beforeEach(() => {
    taskDefinitionRepository = sinon.createStubInstance(TaskDefinitionRepositoryImpl);
    taskDefinitionRepository.getById.callsFake(async () => buildTask());
    taskProcessingLeaseRepository = sinon.createStubInstance(TaskProcessingLeaseRepositoryImpl);
    taskProcessingLeaseRepository.release.resolves();
    scheduledTaskProcessor = sinon.createStubInstance(ScheduledTaskProcessor);
    scheduledTaskProcessor.process.resolves();
    taskScheduleService = sinon.createStubInstance(TaskScheduleService);
    taskScheduleService.resolvePollLimit.returns(50);
    taskScheduleService.resolveLeaseDurationMs.returns(60_000);
    loggerService = sinon.createStubInstance(WinstonLoggerService);

    service = new ScheduledTaskWorkerService(
      taskDefinitionRepository,
      taskProcessingLeaseRepository,
      scheduledTaskProcessor,
      taskScheduleService,
      loggerService,
    );
  });

  afterEach(() => {
    sinon.restore();
  });

  it("logs when no due tasks are found and does not attempt processing", async () => {
    (taskDefinitionRepository.listDueTasks as sinon.SinonStub).resolves([]);

    await service.runCycle("owner-1", new Date("2026-03-25T12:00:00.000Z"));

    sinon.assert.calledOnce(loggerService.debug as sinon.SinonStub);
    sinon.assert.notCalled(taskProcessingLeaseRepository.tryAcquire as sinon.SinonStub);
    sinon.assert.notCalled(scheduledTaskProcessor.process as sinon.SinonStub);
  });

  it("claims, processes, and releases due tasks", async () => {
    const task = buildTask();
    (taskDefinitionRepository.listDueTasks as sinon.SinonStub).resolves([task]);
    (taskProcessingLeaseRepository.tryAcquire as sinon.SinonStub).resolves(true);

    await service.runCycle("owner-1", new Date("2026-03-25T12:01:00.000Z"));

    sinon.assert.calledOnce(scheduledTaskProcessor.process as sinon.SinonStub);
    sinon.assert.calledWith(scheduledTaskProcessor.process as sinon.SinonStub, task);
    sinon.assert.calledOnce(taskProcessingLeaseRepository.release as sinon.SinonStub);
    sinon.assert.calledWith(taskProcessingLeaseRepository.release as sinon.SinonStub, task.id, "owner-1");
    sinon.assert.calledOnce(loggerService.info as sinon.SinonStub);
  });

  it("skips tasks whose lease is already held elsewhere", async () => {
    const task = buildTask();
    (taskDefinitionRepository.listDueTasks as sinon.SinonStub).resolves([task]);
    (taskProcessingLeaseRepository.tryAcquire as sinon.SinonStub).resolves(false);

    await service.runCycle("owner-1", new Date("2026-03-25T12:01:00.000Z"));

    sinon.assert.notCalled(scheduledTaskProcessor.process as sinon.SinonStub);
    sinon.assert.notCalled(taskProcessingLeaseRepository.release as sinon.SinonStub);
    expect((loggerService.debug as sinon.SinonStub).called).to.equal(true);
  });

  it("releases the lease and logs an error when processing fails", async () => {
    const task = buildTask();
    (taskDefinitionRepository.listDueTasks as sinon.SinonStub).resolves([task]);
    (taskProcessingLeaseRepository.tryAcquire as sinon.SinonStub).resolves(true);
    (scheduledTaskProcessor.process as sinon.SinonStub).rejects(new Error("boom"));

    await service.runCycle("owner-1", new Date("2026-03-25T12:01:00.000Z"));

    sinon.assert.calledOnce(taskProcessingLeaseRepository.release as sinon.SinonStub);
    sinon.assert.calledOnce(loggerService.error as sinon.SinonStub);
  });

  it("aborts active processing when lease renewal loses ownership", async () => {
    const clock = sinon.useFakeTimers({ now: new Date("2026-03-25T12:01:00.000Z") });
    const task = buildTask();
    (taskDefinitionRepository.listDueTasks as sinon.SinonStub).resolves([task]);
    (taskProcessingLeaseRepository.tryAcquire as sinon.SinonStub).resolves(true);
    (taskProcessingLeaseRepository.renew as sinon.SinonStub).resolves(false);
    let processingSignal: AbortSignal | undefined;
    (scheduledTaskProcessor.process as sinon.SinonStub).callsFake(async (_task, signal?: AbortSignal) => {
      processingSignal = signal;
      await new Promise<void>(resolve => signal?.addEventListener("abort", () => resolve(), { once: true }));
      signal?.throwIfAborted();
    });

    const cycle = service.runCycle("owner-1", new Date());
    await clock.tickAsync(20_000);
    await cycle;

    expect(processingSignal?.aborted).to.equal(true);
    expect(processingSignal?.reason).to.have.property("message", "scheduled_task_processing_lease_lost");
    sinon.assert.calledOnce(taskProcessingLeaseRepository.renew as sinon.SinonStub);
    sinon.assert.calledOnce(taskProcessingLeaseRepository.release as sinon.SinonStub);
  });
});
