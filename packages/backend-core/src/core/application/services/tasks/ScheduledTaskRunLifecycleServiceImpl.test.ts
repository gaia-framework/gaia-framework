import sinon from "sinon";
import { ScheduledTaskRunLifecycleServiceImpl } from "./ScheduledTaskRunLifecycleServiceImpl.js";
import { RunRepository } from "../../../domain/ports/repositories/runs/RunRepository.js";
import { MessageRepository } from "../../../domain/ports/repositories/conversations/MessageRepository.js";
import { TaskDefinitionRepository } from "../../../domain/ports/repositories/tasks/TaskDefinitionRepository.js";
import { TaskExecutionRepository } from "../../../domain/ports/repositories/tasks/TaskExecutionRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { ScheduledTaskDeliveryRouter } from "./ScheduledTaskDeliveryRouter.js";
import { NotificationAppService } from "../../../../shared/application/services/notifications/NotificationAppService.js";

describe("ScheduledTaskRunLifecycleServiceImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let runRepository: sinon.SinonStubbedInstance<RunRepository>;
  let messageRepository: sinon.SinonStubbedInstance<MessageRepository>;
  let taskDefinitionRepository: sinon.SinonStubbedInstance<TaskDefinitionRepository>;
  let taskExecutionRepository: sinon.SinonStubbedInstance<TaskExecutionRepository>;
  let deliveryRouter: sinon.SinonStubbedInstance<ScheduledTaskDeliveryRouter>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let notificationAppService: sinon.SinonStubbedInstance<NotificationAppService>;
  let service: ScheduledTaskRunLifecycleServiceImpl;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    runRepository = { getById: sandbox.stub() } as unknown as sinon.SinonStubbedInstance<RunRepository>;
    messageRepository = { getMessage: sandbox.stub() } as unknown as sinon.SinonStubbedInstance<MessageRepository>;
    taskDefinitionRepository = { getById: sandbox.stub(), update: sandbox.stub().callsFake(async task => task) } as unknown as sinon.SinonStubbedInstance<TaskDefinitionRepository>;
    taskExecutionRepository = { getById: sandbox.stub(), update: sandbox.stub().callsFake(async execution => execution) } as unknown as sinon.SinonStubbedInstance<TaskExecutionRepository>;
    deliveryRouter = { deliver: sandbox.stub().resolves() } as unknown as sinon.SinonStubbedInstance<ScheduledTaskDeliveryRouter>;
    loggerService = { info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub(), debug: sandbox.stub() } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    notificationAppService = {
      createNotification: sandbox.stub().resolves({} as any),
      listNotifications: sandbox.stub(),
      getNotification: sandbox.stub(),
      updateNotification: sandbox.stub(),
      markNotificationRead: sandbox.stub(),
      markNotificationUnread: sandbox.stub(),
      archiveNotification: sandbox.stub(),
      deleteNotification: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<NotificationAppService>;

    service = new ScheduledTaskRunLifecycleServiceImpl(
      runRepository,
      messageRepository,
      taskDefinitionRepository,
      taskExecutionRepository,
      deliveryRouter,
      notificationAppService,
      loggerService,
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("creates a completion notification for scheduled runs", async () => {
    runRepository.getById.resolves({
      id: "run-1",
      origin: "schedule",
      taskDefinitionId: "task-1",
      taskExecutionId: "exec-1",
      conversationId: "conversation-1",
    } as any);
    taskDefinitionRepository.getById.resolves({
      id: "task-1",
      userId: "user-1",
      status: "active",
      schedule: { recurrenceRule: "0 * * * *" },
      deliveryChannels: ["conversation"],
    } as any);
    taskExecutionRepository.getById.resolves({
      id: "exec-1",
      status: "pending",
    } as any);
    messageRepository.getMessage.resolves({ id: "message-1", content: [{ type: "text", text: "done" }] } as any);

    await service.handleRunCompleted("run-1", "message-1");

    sinon.assert.calledOnce(deliveryRouter.deliver as sinon.SinonStub);
    sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
      userId: "user-1",
      type: "scheduled_task.completed",
      sourceId: "task-1",
      action: sinon.match({ targetId: "conversation-1" }),
    }));
  });

  it("creates a failure notification for scheduled runs", async () => {
    runRepository.getById.resolves({
      id: "run-1",
      origin: "schedule",
      taskDefinitionId: "task-1",
      taskExecutionId: "exec-1",
      conversationId: "conversation-1",
    } as any);
    taskDefinitionRepository.getById.resolves({
      id: "task-1",
      userId: "user-1",
      status: "active",
      schedule: { recurrenceRule: null },
      deliveryChannels: ["conversation"],
    } as any);
    taskExecutionRepository.getById.resolves({
      id: "exec-1",
      status: "pending",
    } as any);

    await service.handleRunFailed("run-1", "processor exploded");

    sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
      userId: "user-1",
      type: "scheduled_task.failed",
      sourceId: "task-1",
      priority: "high",
    }));
  });
});
