import { expect } from "chai";
import sinon from "sinon";
import { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";
import { TaskExecution } from "../../../domain/models/tasks/TaskExecution.js";
import { MessageRepositoryImpl } from "../../../infrastructure/persistence/repositories/messages/MessageRepositoryImpl.js";
import { TaskDefinitionRepositoryImpl } from "../../../infrastructure/persistence/repositories/tasks/TaskDefinitionRepositoryImpl.js";
import { TaskExecutionRepositoryImpl } from "../../../infrastructure/persistence/repositories/tasks/TaskExecutionRepositoryImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { ScheduledTaskConversationRoutingService } from "./ScheduledTaskConversationRoutingService.js";
import { ScheduledTaskDeliveryRouter } from "./ScheduledTaskDeliveryRouter.js";
import { ScheduledRunDispatchService } from "./ScheduledRunDispatchService.js";
import { TaskScheduleService } from "./TaskScheduleService.js";
import { ScheduledTaskProcessor } from "./ScheduledTaskProcessor.js";
import { ScheduledTaskWakeupService } from "./ScheduledTaskWakeupService.js";
import { ConversationActivityService } from "../../../domain/services/conversations/ConversationActivityService.js";
import { NotificationAppService } from "../../../../shared/application/services/notifications/NotificationAppService.js";

describe("ScheduledTaskProcessor", () => {
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let taskDefinitionRepository: sinon.SinonStubbedInstance<TaskDefinitionRepositoryImpl>;
  let taskExecutionRepository: sinon.SinonStubbedInstance<TaskExecutionRepositoryImpl>;
  let messageRepository: sinon.SinonStubbedInstance<MessageRepositoryImpl>;
  let taskScheduleService: sinon.SinonStubbedInstance<TaskScheduleService>;
  let conversationRoutingService: sinon.SinonStubbedInstance<ScheduledTaskConversationRoutingService>;
  let deliveryRouter: sinon.SinonStubbedInstance<ScheduledTaskDeliveryRouter>;
  let scheduledRunDispatchService: sinon.SinonStubbedInstance<ScheduledRunDispatchService>;
  let scheduledTaskWakeupService: sinon.SinonStubbedInstance<ScheduledTaskWakeupService>;
  let conversationActivityService: sinon.SinonStubbedInstance<ConversationActivityService>;
  let notificationAppService: sinon.SinonStubbedInstance<NotificationAppService>;
  let service: ScheduledTaskProcessor;

  const buildMessageTask = (): TaskDefinition => ({
    id: "task-message",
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

  const buildRunTask = (): TaskDefinition => ({
    ...buildMessageTask(),
    id: "task-run",
    executionMode: "run",
    conversationRoutingPolicy: "dedicated_conversation",
    schedule: {
      recurrenceRule: "0 * * * *",
      timezone: "UTC",
    },
    payload: {
      kind: "run",
      content: [{ type: "text", text: "Generate a brief" }],
    },
  });

  beforeEach(() => {
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    taskDefinitionRepository = sinon.createStubInstance(TaskDefinitionRepositoryImpl);
    taskDefinitionRepository.update.callsFake(async (task) => task);
    taskExecutionRepository = sinon.createStubInstance(TaskExecutionRepositoryImpl);
    taskExecutionRepository.create.callsFake(async (execution) => execution);
    taskExecutionRepository.createOrGet.callsFake(async (execution) => execution);
    taskExecutionRepository.getByTaskAndScheduledFor.resolves(null);
    taskExecutionRepository.getRunningByTask.resolves(null);
    taskExecutionRepository.update.callsFake(async (execution) => execution);
    messageRepository = sinon.createStubInstance(MessageRepositoryImpl);
    messageRepository.save.callsFake(async (message) => message);
    messageRepository.getMessage.resolves(null);
    taskScheduleService = sinon.createStubInstance(TaskScheduleService);
    taskScheduleService.buildPostExecutionState.returns({
      status: "completed",
      lastTriggeredAt: new Date("2026-03-25T12:00:00.000Z"),
      updatedAt: new Date("2026-03-25T12:00:02.000Z"),
    });
    conversationRoutingService = sinon.createStubInstance(ScheduledTaskConversationRoutingService);
    conversationRoutingService.resolveConversation.resolves("conv-1");
    deliveryRouter = sinon.createStubInstance(ScheduledTaskDeliveryRouter);
    deliveryRouter.deliver.resolves();
    scheduledRunDispatchService = sinon.createStubInstance(ScheduledRunDispatchService);
    scheduledRunDispatchService.dispatch.resolves({ runId: "run-1", triggerMessageId: "trigger-1" });
    scheduledTaskWakeupService = sinon.createStubInstance(ScheduledTaskWakeupService);
    scheduledTaskWakeupService.scheduleTask.resolves();
    conversationActivityService = {
      recordMessageActivity: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<ConversationActivityService>;
    notificationAppService = {
      createNotification: sinon.stub().resolves({ id: 'notification-1' } as any),
      listNotifications: sinon.stub(),
      getNotification: sinon.stub(),
      updateNotification: sinon.stub(),
      markNotificationRead: sinon.stub(),
      markNotificationUnread: sinon.stub(),
      archiveNotification: sinon.stub(),
      deleteNotification: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<NotificationAppService>;

    service = new ScheduledTaskProcessor(
      loggerService,
      taskDefinitionRepository,
      taskExecutionRepository,
      messageRepository,
      conversationActivityService,
      taskScheduleService,
      conversationRoutingService,
      deliveryRouter,
      scheduledRunDispatchService,
      scheduledTaskWakeupService,
      notificationAppService,
    );
  });

  afterEach(() => {
    sinon.restore();
  });

  it("creates, delivers, and completes one-time scheduled message executions", async () => {
    const task = buildMessageTask();

    await service.process(task);

    sinon.assert.calledOnce(taskExecutionRepository.createOrGet as sinon.SinonStub);
    sinon.assert.calledOnce(deliveryRouter.deliver as sinon.SinonStub);
    sinon.assert.calledOnce(conversationActivityService.recordMessageActivity as sinon.SinonStub);
    const updatedExecution = (taskExecutionRepository.update as sinon.SinonStub).firstCall.args[0] as TaskExecution;
    expect(updatedExecution.status).to.equal("completed");
    expect(updatedExecution.messageId).to.be.a("string");
    const updatedTask = (taskDefinitionRepository.update as sinon.SinonStub).firstCall.args[0] as TaskDefinition;
    expect(updatedTask.status).to.equal("completed");
    expect(updatedTask.lastTriggeredAt?.toISOString()).to.equal("2026-03-25T12:00:00.000Z");
    sinon.assert.calledOnce(scheduledTaskWakeupService.scheduleTask as sinon.SinonStub);
    sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
      userId: 'user-1',
      type: 'scheduled_task.completed',
      sourceId: 'task-message',
      action: sinon.match({ targetId: 'conv-1' }),
    }));
  });

  it("dispatches scheduled runs and advances recurring state", async () => {
    const task = buildRunTask();
    const existingExecution: TaskExecution = {
      id: "execution-1",
      taskDefinitionId: task.id,
      userId: task.userId,
      executionMode: "run",
      status: "running",
      scheduledFor: task.nextTriggerAt,
      startedAt: new Date("2026-03-25T12:00:00.000Z"),
      createdAt: new Date("2026-03-25T12:00:00.000Z"),
      updatedAt: new Date("2026-03-25T12:00:00.000Z"),
      deliveryChannels: task.deliveryChannels,
    };
    (taskExecutionRepository.getByTaskAndScheduledFor as sinon.SinonStub).resolves(existingExecution);
    (taskScheduleService.buildPostExecutionState as sinon.SinonStub).returns({
      status: "active",
      lastTriggeredAt: task.nextTriggerAt,
      nextTriggerAt: new Date("2026-03-25T13:00:00.000Z"),
      updatedAt: new Date("2026-03-25T12:00:02.000Z"),
    });

    await service.process(task);

    sinon.assert.calledOnce(scheduledRunDispatchService.dispatch as sinon.SinonStub);
    const updatedExecution = (taskExecutionRepository.update as sinon.SinonStub).firstCall.args[0] as TaskExecution;
    expect(updatedExecution.status).to.equal("awaiting_run");
    expect(updatedExecution.runId).to.equal("run-1");
    const updatedTask = (taskDefinitionRepository.update as sinon.SinonStub).firstCall.args[0] as TaskDefinition;
    expect(updatedTask.status).to.equal("active");
    expect(updatedTask.nextTriggerAt.toISOString()).to.equal("2026-03-25T13:00:00.000Z");
    sinon.assert.calledOnce(scheduledTaskWakeupService.scheduleTask as sinon.SinonStub);
  });

  it("skips recurring run occurrences when a previous run is still active", async () => {
    const task = buildRunTask();
    const runningExecution: TaskExecution = {
      id: "execution-running",
      taskDefinitionId: task.id,
      userId: task.userId,
      executionMode: "run",
      status: "awaiting_run",
      scheduledFor: new Date("2026-03-25T11:00:00.000Z"),
      startedAt: new Date("2026-03-25T11:00:00.000Z"),
      createdAt: new Date("2026-03-25T11:00:00.000Z"),
      updatedAt: new Date("2026-03-25T11:00:00.000Z"),
      deliveryChannels: task.deliveryChannels,
    };
    (taskExecutionRepository.getRunningByTask as sinon.SinonStub).resolves(runningExecution);
    (taskScheduleService.buildPostExecutionState as sinon.SinonStub).returns({
      status: "active",
      lastTriggeredAt: task.nextTriggerAt,
      nextTriggerAt: new Date("2026-03-25T13:00:00.000Z"),
      updatedAt: new Date("2026-03-25T12:00:02.000Z"),
    });

    await service.process(task);

    const createdExecution = (taskExecutionRepository.createOrGet as sinon.SinonStub).firstCall.args[0] as TaskExecution;
    expect(createdExecution.status).to.equal("skipped");
    expect(createdExecution.skipReason).to.equal("skip_if_running");
    sinon.assert.notCalled(scheduledRunDispatchService.dispatch as sinon.SinonStub);
    sinon.assert.calledOnce(scheduledTaskWakeupService.scheduleTask as sinon.SinonStub);
    sinon.assert.calledOnce(loggerService.warn as sinon.SinonStub);
  });

  it("marks executions and one-time tasks as failed when processing throws", async () => {
    const task = buildMessageTask();
    const existingExecution: TaskExecution = {
      id: "execution-1",
      taskDefinitionId: task.id,
      userId: task.userId,
      executionMode: "message",
      status: "running",
      scheduledFor: task.nextTriggerAt,
      startedAt: new Date("2026-03-25T12:00:00.000Z"),
      createdAt: new Date("2026-03-25T12:00:00.000Z"),
      updatedAt: new Date("2026-03-25T12:00:00.000Z"),
      deliveryChannels: task.deliveryChannels,
    };
    (taskExecutionRepository.getByTaskAndScheduledFor as sinon.SinonStub).resolves(existingExecution);
    (conversationRoutingService.resolveConversation as sinon.SinonStub).rejects(new Error("conversation missing"));

    await expect(service.process(task)).to.be.rejectedWith("conversation missing");

    const updatedExecution = (taskExecutionRepository.update as sinon.SinonStub).firstCall.args[0] as TaskExecution;
    expect(updatedExecution.status).to.equal("failed");
    const updatedTask = (taskDefinitionRepository.update as sinon.SinonStub).firstCall.args[0] as TaskDefinition;
    expect(updatedTask.status).to.equal("failed");
    expect(updatedTask.lastErrorMessage).to.equal("conversation missing");
    sinon.assert.calledOnce(scheduledTaskWakeupService.scheduleTask as sinon.SinonStub);
    sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
      userId: 'user-1',
      type: 'scheduled_task.failed',
      sourceId: 'task-message',
    }));
    sinon.assert.calledOnce(loggerService.error as sinon.SinonStub);
  });

  it("does nothing for already-completed executions to preserve idempotence", async () => {
    const task = buildMessageTask();
    (taskExecutionRepository.getByTaskAndScheduledFor as sinon.SinonStub).resolves({
      id: "execution-1",
      taskDefinitionId: task.id,
      userId: task.userId,
      executionMode: "message",
      status: "completed",
      scheduledFor: task.nextTriggerAt,
      startedAt: new Date("2026-03-25T12:00:00.000Z"),
      completedAt: new Date("2026-03-25T12:00:01.000Z"),
      createdAt: new Date("2026-03-25T12:00:00.000Z"),
      updatedAt: new Date("2026-03-25T12:00:01.000Z"),
      deliveryChannels: task.deliveryChannels,
      messageId: "message-1",
    });

    await service.process(task);

    sinon.assert.notCalled(messageRepository.save as sinon.SinonStub);
    sinon.assert.notCalled(deliveryRouter.deliver as sinon.SinonStub);
    sinon.assert.notCalled(taskDefinitionRepository.update as sinon.SinonStub);
    sinon.assert.notCalled(scheduledTaskWakeupService.scheduleTask as sinon.SinonStub);
  });

  it("advances recurring tasks past a previously completed occurrence instead of getting stuck", async () => {
    const task = buildMessageTask();
    task.schedule = {
      recurrenceRule: "0 * * * * *",
      timezone: "UTC",
    };
    task.status = "active";
    task.nextTriggerAt = new Date("2099-03-25T12:00:00.000Z");

    (taskExecutionRepository.getByTaskAndScheduledFor as sinon.SinonStub).resolves({
      id: "execution-1",
      taskDefinitionId: task.id,
      userId: task.userId,
      executionMode: "message",
      status: "completed",
      scheduledFor: task.nextTriggerAt,
      startedAt: new Date("2099-03-25T12:00:00.000Z"),
      completedAt: new Date("2099-03-25T12:00:01.000Z"),
      createdAt: new Date("2099-03-25T12:00:00.000Z"),
      updatedAt: new Date("2099-03-25T12:00:01.000Z"),
      deliveryChannels: task.deliveryChannels,
      messageId: "message-1",
    });
    (taskScheduleService.buildPostExecutionState as sinon.SinonStub).returns({
      status: "active",
      lastTriggeredAt: task.nextTriggerAt,
      nextTriggerAt: new Date("2099-03-25T12:01:00.000Z"),
      updatedAt: new Date("2099-03-25T12:00:02.000Z"),
    });

    await service.process(task);

    sinon.assert.notCalled(messageRepository.save as sinon.SinonStub);
    sinon.assert.notCalled(deliveryRouter.deliver as sinon.SinonStub);
    sinon.assert.calledOnce(taskDefinitionRepository.update as sinon.SinonStub);
    sinon.assert.calledOnce(scheduledTaskWakeupService.scheduleTask as sinon.SinonStub);
    const updatedTask = (taskDefinitionRepository.update as sinon.SinonStub).firstCall.args[0] as TaskDefinition;
    expect(updatedTask.status).to.equal("active");
    expect(updatedTask.nextTriggerAt.toISOString()).to.equal("2099-03-25T12:01:00.000Z");
    expect(updatedTask.lastTriggeredAt?.toISOString()).to.equal("2099-03-25T12:00:00.000Z");
  });

  it("creates a new execution for the next recurring occurrence after reconciling a stale completed one", async () => {
    const clock = sinon.useFakeTimers(new Date("2099-03-25T12:05:00.000Z"));
    const task = buildMessageTask();
    task.schedule = {
      recurrenceRule: "0 * * * * *",
      timezone: "UTC",
    };
    task.nextTriggerAt = new Date("2099-03-25T12:00:00.000Z");

    (taskExecutionRepository.getByTaskAndScheduledFor as sinon.SinonStub)
      .onFirstCall()
      .resolves({
        id: "execution-1",
        taskDefinitionId: task.id,
        userId: task.userId,
        executionMode: "message",
        status: "completed",
        scheduledFor: new Date("2099-03-25T12:00:00.000Z"),
        startedAt: new Date("2099-03-25T12:00:00.000Z"),
        completedAt: new Date("2099-03-25T12:00:01.000Z"),
        createdAt: new Date("2099-03-25T12:00:00.000Z"),
        updatedAt: new Date("2099-03-25T12:00:01.000Z"),
        deliveryChannels: task.deliveryChannels,
        messageId: "message-1",
      })
      .onSecondCall()
      .resolves(null);

    (taskScheduleService.buildPostExecutionState as sinon.SinonStub)
      .onFirstCall()
      .returns({
        status: "active",
        lastTriggeredAt: new Date("2099-03-25T12:00:00.000Z"),
        nextTriggerAt: new Date("2099-03-25T12:01:00.000Z"),
        updatedAt: new Date("2099-03-25T12:00:02.000Z"),
      })
      .onSecondCall()
      .returns({
        status: "active",
        lastTriggeredAt: new Date("2099-03-25T12:01:00.000Z"),
        nextTriggerAt: new Date("2099-03-25T12:02:00.000Z"),
        updatedAt: new Date("2099-03-25T12:01:02.000Z"),
      });

    await service.process(task);

    sinon.assert.calledOnce(taskExecutionRepository.createOrGet as sinon.SinonStub);
    const createdExecution = (taskExecutionRepository.createOrGet as sinon.SinonStub).firstCall.args[0] as TaskExecution;
    expect(createdExecution.scheduledFor.toISOString()).to.equal("2099-03-25T12:01:00.000Z");
    sinon.assert.calledOnce(deliveryRouter.deliver as sinon.SinonStub);
    const updatedExecution = (taskExecutionRepository.update as sinon.SinonStub).firstCall.args[0] as TaskExecution;
    expect(updatedExecution.status).to.equal("completed");
    expect(updatedExecution.scheduledFor.toISOString()).to.equal("2099-03-25T12:01:00.000Z");
    sinon.assert.calledTwice(taskDefinitionRepository.update as sinon.SinonStub);
    const finalUpdatedTask = (taskDefinitionRepository.update as sinon.SinonStub).secondCall.args[0] as TaskDefinition;
    expect(finalUpdatedTask.lastTriggeredAt?.toISOString()).to.equal("2099-03-25T12:01:00.000Z");
    expect(finalUpdatedTask.nextTriggerAt.toISOString()).to.equal("2099-03-25T12:02:00.000Z");
    sinon.assert.calledOnce(scheduledTaskWakeupService.scheduleTask as sinon.SinonStub);

    clock.restore();
  });
});
