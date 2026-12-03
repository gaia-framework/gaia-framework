import { expect } from "chai";
import sinon from "sinon";
import { TaskDefinitionServiceImpl } from "./TaskDefinitionServiceImpl.js";
import { ScheduledTaskWakeupService } from "./ScheduledTaskWakeupService.js";
import { TaskScheduleService } from "./TaskScheduleService.js";
import { ConversationAppServiceImpl } from "../conversations/ConversationAppServiceImpl.js";
import { TaskDefinitionRepositoryImpl } from "../../../infrastructure/persistence/repositories/tasks/TaskDefinitionRepositoryImpl.js";
import { TaskExecutionRepositoryImpl } from "../../../infrastructure/persistence/repositories/tasks/TaskExecutionRepositoryImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { TaskDefinition } from "../../../domain/models/tasks/TaskDefinition.js";

describe("TaskDefinitionServiceImpl", () => {
  let taskDefinitionRepository: sinon.SinonStubbedInstance<TaskDefinitionRepositoryImpl>;
  let taskExecutionRepository: sinon.SinonStubbedInstance<TaskExecutionRepositoryImpl>;
  let taskScheduleService: sinon.SinonStubbedInstance<TaskScheduleService>;
  let conversationAppService: sinon.SinonStubbedInstance<ConversationAppServiceImpl>;
  let scheduledTaskWakeupService: sinon.SinonStubbedInstance<ScheduledTaskWakeupService>;
  let loggerService: sinon.SinonStubbedInstance<WinstonLoggerService>;
  let service: TaskDefinitionServiceImpl;

  beforeEach(() => {
    taskDefinitionRepository = sinon.createStubInstance(TaskDefinitionRepositoryImpl);
    taskDefinitionRepository.save.callsFake(async (task: TaskDefinition) => task);
    taskDefinitionRepository.update.callsFake(async (task: TaskDefinition) => task);

    taskExecutionRepository = sinon.createStubInstance(TaskExecutionRepositoryImpl);

    taskScheduleService = sinon.createStubInstance(TaskScheduleService);
    taskScheduleService.computeInitialNextTriggerAt.callsFake((schedule: { dueAt?: Date }) => {
      return schedule.dueAt ?? new Date("2026-01-01T00:00:00.000Z");
    });

    conversationAppService = sinon.createStubInstance(ConversationAppServiceImpl);
    scheduledTaskWakeupService = sinon.createStubInstance(ScheduledTaskWakeupService);
    scheduledTaskWakeupService.scheduleTask.resolves();
    scheduledTaskWakeupService.unscheduleTask.resolves();

    loggerService = sinon.createStubInstance(WinstonLoggerService);

    service = new TaskDefinitionServiceImpl(
      taskDefinitionRepository,
      taskExecutionRepository,
      taskScheduleService,
      conversationAppService,
      scheduledTaskWakeupService,
      loggerService,
    );
  });

  afterEach(() => {
    sinon.restore();
  });

  it("resolves relative delays on the server instead of trusting AI-computed dueAt values", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-03-25T18:23:00.000Z"));
    (conversationAppService.getConversationById as sinon.SinonStub).resolves({
      id: "conv-1",
      userId: "user-1",
      model: "gpt-4o",
      title: "Current conversation",
    });

    const task = await service.createTask(
      "user-1",
      {
        executionMode: "message",
        deliveryChannels: ["conversation"],
        schedule: {
          relative: {
            amount: 3,
            unit: "minutes",
          },
          timezone: "America/New_York",
        },
        payload: {
          kind: "message",
          content: [{ type: "text", text: "eat your veggies!!!" }],
        },
      },
      { conversationId: "conv-1" },
    );

    expect(task.schedule.dueAt?.toISOString()).to.equal("2026-03-25T18:26:00.000Z");
    expect(task.nextTriggerAt.toISOString()).to.equal("2026-03-25T18:26:00.000Z");

    clock.restore();
  });

  it("allows relative scheduling without timezone and defaults stored timezone safely", async () => {
    const clock = sinon.useFakeTimers(new Date("2026-03-25T19:33:57.182Z"));
    (conversationAppService.getConversationById as sinon.SinonStub).resolves({
      id: "conv-1",
      userId: "user-1",
      model: "gpt-4o",
      title: "Current conversation",
    });

    const task = await service.createTask(
      "user-1",
      {
        executionMode: "message",
        deliveryChannels: ["conversation"],
        schedule: {
          relative: {
            amount: 1,
            unit: "minutes",
          },
        },
        payload: {
          kind: "message",
          content: [{ type: "text", text: "Reminder" }],
        },
      },
      { conversationId: "conv-1" },
    );

    expect(task.schedule.timezone).to.equal("UTC");
    expect(task.schedule.dueAt?.toISOString()).to.equal("2026-03-25T19:34:57.182Z");
    clock.restore();
  });

  it("requires timezone when using localDateTime", async () => {
    await expect(service.createTask(
      "user-1",
      {
        executionMode: "message",
        deliveryChannels: ["conversation"],
        schedule: {
          localDateTime: "2026-03-25T14:26:00",
        },
        payload: {
          kind: "message",
          content: [{ type: "text", text: "Reminder" }],
        },
      },
      { conversationId: "conv-1" },
    )).to.be.rejectedWith("timezone is required when using localDateTime");
  });

  it("resolves localDateTime in the provided timezone into the correct absolute dueAt", async () => {
    (conversationAppService.getConversationById as sinon.SinonStub).resolves({
      id: "conv-1",
      userId: "user-1",
      model: "gpt-4o",
      title: "Current conversation",
    });

    const task = await service.createTask(
      "user-1",
      {
        executionMode: "message",
        deliveryChannels: ["conversation"],
        schedule: {
          localDateTime: "2026-03-25T14:26:00",
          timezone: "America/New_York",
        },
        payload: {
          kind: "message",
          content: [{ type: "text", text: "Reminder" }],
        },
      },
      { conversationId: "conv-1" },
    );

    expect(task.schedule.dueAt?.toISOString()).to.equal("2026-03-25T18:26:00.000Z");
  });

  it("rejects conflicting one-time schedule intents", async () => {
    await expect(service.createTask(
      "user-1",
      {
        executionMode: "message",
        deliveryChannels: ["conversation"],
        schedule: {
          dueAt: "2026-03-26T10:00:00.000Z",
          relative: {
            amount: 3,
            unit: "minutes",
          },
          timezone: "UTC",
        },
        payload: {
          kind: "message",
          content: [{ type: "text", text: "Reminder" }],
        },
      },
      { conversationId: "conv-1" },
    )).to.be.rejectedWith("exactly one one-time schedule intent");
  });

  it("defaults one-time message reminders to the current conversation", async () => {
    (conversationAppService.getConversationById as sinon.SinonStub).resolves({
      id: "conv-1",
      userId: "user-1",
      model: "gpt-4o",
      title: "Current conversation",
    });

    const task = await service.createTask(
      "user-1",
      {
        executionMode: "message",
        deliveryChannels: ["conversation"],
        schedule: {
          dueAt: "2026-03-26T10:00:00.000Z",
          timezone: "UTC",
        },
        payload: {
          kind: "message",
          content: [{ type: "text", text: "Remind me to stretch" }],
        },
      },
      { conversationId: "conv-1" },
    );

    expect(task.conversationRoutingPolicy).to.equal("reply_to_origin");
    expect(task.originConversationId).to.equal("conv-1");
    expect(task.targetConversationId).to.be.undefined;
    sinon.assert.calledOnce(conversationAppService.getConversationById as sinon.SinonStub);
  });

  it("normalizes text-only scheduled task payload items to typed text content", async () => {
    (conversationAppService.getConversationById as sinon.SinonStub).resolves({
      id: "conv-1",
      userId: "user-1",
      model: "gpt-5.4",
      title: "Current conversation",
    });

    const task = await service.createTask(
      "user-1",
      {
        executionMode: "message",
        deliveryChannels: ["conversation"],
        schedule: {
          dueAt: "2026-03-26T10:00:00.000Z",
          timezone: "UTC",
        },
        payload: {
          kind: "message",
          content: [{ text: "Reminder: brush your teeth." } as any],
        },
      },
      { conversationId: "conv-1" },
    );

    expect(task.payload).to.deep.equal({
      kind: "message",
      content: [{ type: "text", text: "Reminder: brush your teeth." }],
    });
  });

  it("rejects reasoning_text content for scheduled task payloads", async () => {
    (conversationAppService.getConversationById as sinon.SinonStub).resolves({
      id: "conv-1",
      userId: "user-1",
      model: "gpt-5.4",
      title: "Current conversation",
    });

    await expect(service.createTask(
      "user-1",
      {
        executionMode: "message",
        deliveryChannels: ["conversation"],
        schedule: {
          dueAt: "2026-03-26T10:00:00.000Z",
          timezone: "UTC",
        },
        payload: {
          kind: "message",
          content: [{ type: "reasoning_text", text: "Internal chain of thought" } as any],
        },
      },
      { conversationId: "conv-1" },
    )).to.be.rejectedWith("Scheduled task content items must be plain text");
  });

  it("rejects image content for scheduled task payloads", async () => {
    (conversationAppService.getConversationById as sinon.SinonStub).resolves({
      id: "conv-1",
      userId: "user-1",
      model: "gpt-5.4",
      title: "Current conversation",
    });

    await expect(service.createTask(
      "user-1",
      {
        executionMode: "message",
        deliveryChannels: ["conversation"],
        schedule: {
          dueAt: "2026-03-26T10:00:00.000Z",
          timezone: "UTC",
        },
        payload: {
          kind: "message",
          content: [{ type: "image", url: "https://example.com/image.png" } as any],
        },
      },
      { conversationId: "conv-1" },
    )).to.be.rejectedWith("Scheduled task content items must be plain text");
  });

  it("defaults recurring and run-based work to dedicated conversations while preserving origin context", async () => {
    (conversationAppService.getConversationById as sinon.SinonStub).resolves({
      id: "conv-1",
      userId: "user-1",
      model: "gpt-4o",
      title: "Current conversation",
    });

    const task = await service.createTask(
      "user-1",
      {
        executionMode: "run",
        deliveryChannels: ["conversation", "websocket"],
        schedule: {
          recurrenceRule: "*/15 * * * *",
          timezone: "UTC",
        },
        payload: {
          kind: "run",
          content: [{ type: "text", text: "Check my morning brief" }],
        },
      },
      { conversationId: "conv-1" },
    );

    expect(task.conversationRoutingPolicy).to.equal("dedicated_conversation");
    expect(task.originConversationId).to.equal("conv-1");
    expect(task.targetConversationId).to.be.undefined;
    sinon.assert.calledOnce(scheduledTaskWakeupService.scheduleTask as sinon.SinonStub);
    sinon.assert.calledOnceWithExactly(
      conversationAppService.getConversationById as sinon.SinonStub,
      "conv-1",
    );
  });

  it("rejects a dedicated task whose origin conversation belongs to another user", async () => {
    (conversationAppService.getConversationById as sinon.SinonStub).resolves({
      id: "conv-other",
      userId: "user-2",
      model: "gpt-4o",
      title: "Another user's conversation",
    });

    await expect(service.createTask(
      "user-1",
      {
        executionMode: "run",
        conversationRoutingPolicy: "dedicated_conversation",
        deliveryChannels: ["conversation", "websocket"],
        schedule: {
          recurrenceRule: "*/15 * * * *",
          timezone: "UTC",
        },
        payload: {
          kind: "run",
          content: [{ type: "text", text: "Check my morning brief" }],
        },
      },
      { conversationId: "conv-other" },
    )).to.be.rejectedWith("Origin conversation not found or not owned by the user");

    sinon.assert.notCalled(scheduledTaskWakeupService.scheduleTask as sinon.SinonStub);
  });

  it("rejects reply_to_origin when no origin conversation context is available", async () => {
    await expect(
      service.createTask("user-1", {
        executionMode: "message",
        conversationRoutingPolicy: "reply_to_origin",
        deliveryChannels: ["conversation"],
        schedule: {
          dueAt: "2026-03-26T10:00:00.000Z",
          timezone: "UTC",
        },
        payload: {
          kind: "message",
          content: [{ type: "text", text: "Reminder" }],
        },
      }),
    ).to.be.rejectedWith("originConversationId is required when using reply_to_origin routing");
  });

  it("clears any dedicated target when switching an existing task back to reply_to_origin", async () => {
    const existingTask: TaskDefinition = {
      id: "task-1",
      userId: "user-1",
      triggerType: "schedule",
      executionMode: "message",
      status: "active",
      originConversationId: "conv-1",
      targetConversationId: "dedicated-1",
      conversationRoutingPolicy: "dedicated_conversation",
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

    (taskDefinitionRepository.getById as sinon.SinonStub).resolves(existingTask);
    (conversationAppService.getConversationById as sinon.SinonStub).resolves({
      id: "conv-1",
      userId: "user-1",
      model: "gpt-4o",
      title: "Current conversation",
    });

    const updatedTask = await service.updateTask(
      "task-1",
      "user-1",
      {
        conversationRoutingPolicy: "reply_to_origin",
      },
    );

    expect(updatedTask.conversationRoutingPolicy).to.equal("reply_to_origin");
    expect(updatedTask.targetConversationId).to.be.undefined;
    sinon.assert.calledOnce(scheduledTaskWakeupService.scheduleTask as sinon.SinonStub);
  });

  it("unschedules paused and cancelled tasks and reschedules resumed tasks", async () => {
    const existingTask: TaskDefinition = {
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
    (taskDefinitionRepository.getById as sinon.SinonStub).resolves(existingTask);
    (taskScheduleService.computeInitialNextTriggerAt as sinon.SinonStub).returns(
      new Date("2026-03-26T11:00:00.000Z"),
    );

    await service.pauseTask("task-1", "user-1");
    await service.resumeTask("task-1", "user-1");
    await service.cancelTask("task-1", "user-1");
    await service.deleteTask("task-1", "user-1");

    sinon.assert.callCount(scheduledTaskWakeupService.unscheduleTask as sinon.SinonStub, 3);
    sinon.assert.calledOnce(scheduledTaskWakeupService.scheduleTask as sinon.SinonStub);
  });
});
