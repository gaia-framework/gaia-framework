import { expect } from "chai";
import sinon from "sinon";
import { ScheduledTaskConversationRoutingService } from "./ScheduledTaskConversationRoutingService.js";
import { ConversationAppServiceImpl } from "../conversations/ConversationAppServiceImpl.js";
import { TaskDefinitionRepositoryImpl } from "../../../infrastructure/persistence/repositories/tasks/TaskDefinitionRepositoryImpl.js";
import ModelServiceImpl from "../../../domain/services/models/ModelServiceImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";

describe("ScheduledTaskConversationRoutingService", () => {
  let conversationAppService: sinon.SinonStubbedInstance<ConversationAppServiceImpl>;
  let taskDefinitionRepository: sinon.SinonStubbedInstance<TaskDefinitionRepositoryImpl>;
  let modelService: sinon.SinonStubbedInstance<ModelServiceImpl>;
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let service: ScheduledTaskConversationRoutingService;

  beforeEach(() => {
    conversationAppService = sinon.createStubInstance(ConversationAppServiceImpl);

    taskDefinitionRepository = sinon.createStubInstance(TaskDefinitionRepositoryImpl);
    taskDefinitionRepository.update.callsFake(async (task: TaskDefinition) => task);

    modelService = sinon.createStubInstance(ModelServiceImpl);
    modelService.getDefaultModel.returns("gpt-4o");

    loggerService = sinon.createStubInstance(WinstonLoggerService);

    service = new ScheduledTaskConversationRoutingService(
      conversationAppService,
      taskDefinitionRepository,
      modelService,
      loggerService,
    );
  });

  afterEach(() => {
    sinon.restore();
  });

  it("returns the origin conversation for reply_to_origin tasks", async () => {
    const task: TaskDefinition = {
      id: "task-1",
      userId: "user-1",
      triggerType: "schedule",
      executionMode: "message",
      status: "active",
      originConversationId: "conv-1",
      conversationRoutingPolicy: "reply_to_origin",
      deliveryChannels: ["conversation"],
      schedule: {
        dueAt: new Date("2026-03-26T10:00:00.000Z"),
        timezone: "UTC",
      },
      payload: {
        kind: "message",
        content: [{ type: "text", text: "Reminder" }],
      },
      nextTriggerAt: new Date("2026-03-26T10:00:00.000Z"),
      createdAt: new Date("2026-03-25T10:00:00.000Z"),
      updatedAt: new Date("2026-03-25T10:00:00.000Z"),
    };

    (conversationAppService.getConversationById as sinon.SinonStub).resolves({
      id: "conv-1",
      userId: "user-1",
      model: "gpt-4o",
      title: "Current conversation",
    });

    const conversationId = await service.resolveConversation(task);

    expect(conversationId).to.equal("conv-1");
    sinon.assert.calledOnce(conversationAppService.getConversationById as sinon.SinonStub);
  });

  it("creates a dedicated task conversation and persists its id", async () => {
    const task: TaskDefinition = {
      id: "task-2",
      userId: "user-1",
      triggerType: "schedule",
      executionMode: "run",
      status: "active",
      originConversationId: "conv-1",
      conversationRoutingPolicy: "dedicated_conversation",
      deliveryChannels: ["conversation", "websocket"],
      schedule: {
        recurrenceRule: "0 * * * *",
        timezone: "UTC",
      },
      payload: {
        kind: "run",
        content: [{ type: "text", text: "Generate a status brief" }],
      },
      nextTriggerAt: new Date("2026-03-26T10:00:00.000Z"),
      createdAt: new Date("2026-03-25T10:00:00.000Z"),
      updatedAt: new Date("2026-03-25T10:00:00.000Z"),
    };

    (conversationAppService.getInternalConversationRoute as sinon.SinonStub).resolves({
      id: "conv-1",
      userId: "user-1",
      model: "gpt-4o",
      title: "Current conversation",
      source: "discord",
      sourceConversationId: "discord-thread-1",
      sourceServiceUserId: "bot-service-1",
    });
    (conversationAppService.createConversation as sinon.SinonStub).resolves({
      id: "scheduled-conv-1",
      userId: "user-1",
      model: "gpt-4o",
      title: "Scheduled task task-2",
      sourceConversationId: "discord-thread-1",
    });

    const conversationId = await service.resolveConversation(task);

    expect(conversationId).to.equal("scheduled-conv-1");
    expect(task.targetConversationId).to.equal("scheduled-conv-1");
    sinon.assert.calledOnce(conversationAppService.createConversation as sinon.SinonStub);
    expect((conversationAppService.createConversation as sinon.SinonStub).firstCall.args[0]).to.deep.include({
      userId: "user-1",
      model: "gpt-4o",
      title: "Scheduled task task-2",
      source: "discord",
      sourceConversationId: "discord-thread-1",
    });
    expect((conversationAppService.createConversation as sinon.SinonStub).firstCall.args[2]).to.deep.equal({
      sourceServiceUserId: "bot-service-1",
      sourceExternalProvider: "discord",
    });
    sinon.assert.calledOnce(taskDefinitionRepository.update as sinon.SinonStub);
  });

  it("uses scheduled_task source only when the origin conversation has no external source", async () => {
    const task: TaskDefinition = {
      id: "task-3",
      userId: "user-1",
      triggerType: "schedule",
      executionMode: "run",
      status: "active",
      originConversationId: "conv-2",
      conversationRoutingPolicy: "dedicated_conversation",
      deliveryChannels: ["conversation"],
      schedule: {
        recurrenceRule: "0 * * * *",
        timezone: "UTC",
      },
      payload: {
        kind: "run",
        content: [{ type: "text", text: "Generate a status brief" }],
      },
      nextTriggerAt: new Date("2026-03-26T10:00:00.000Z"),
      createdAt: new Date("2026-03-25T10:00:00.000Z"),
      updatedAt: new Date("2026-03-25T10:00:00.000Z"),
    };

    (conversationAppService.getInternalConversationRoute as sinon.SinonStub).resolves({
      id: "conv-2",
      userId: "user-1",
      model: "gpt-4o",
      title: "Current conversation",
    });
    (conversationAppService.createConversation as sinon.SinonStub).resolves({
      id: "scheduled-conv-2",
      userId: "user-1",
      model: "gpt-4o",
      title: "Scheduled task task-3",
      source: "scheduled_task",
    });

    const conversationId = await service.resolveConversation(task);

    expect(conversationId).to.equal("scheduled-conv-2");
    expect((conversationAppService.createConversation as sinon.SinonStub).firstCall.args[0]).to.deep.equal({
      userId: "user-1",
      model: "gpt-4o",
      title: "Scheduled task task-3",
      source: "scheduled_task",
      sourceConversationId: undefined,
    });
  });
});
