import { expect } from "chai";
import sinon from "sinon";
import { ScheduledTaskTool } from "./ScheduledTaskTool.js";
import { scheduledTaskToolSchemas } from "./schemas.js";
import { TaskDefinitionService } from "../../../../../application/services/tasks/TaskDefinitionService.js";

describe("ScheduledTaskTool", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("passes injected conversation context into createTask instead of AI-provided conversation ids", async () => {
    const taskDefinitionService = {
      createTask: sinon.stub().resolves({ id: "task-1" }),
      getTask: sinon.stub(),
      listTasks: sinon.stub(),
      updateTask: sinon.stub(),
      pauseTask: sinon.stub(),
      resumeTask: sinon.stub(),
      cancelTask: sinon.stub(),
      deleteTask: sinon.stub(),
      listExecutions: sinon.stub(),
      getExecution: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<TaskDefinitionService>;

    const tool = new ScheduledTaskTool(taskDefinitionService);
    const mappings = tool.getFunctionMappings();

    await mappings.create_scheduled_task({
      executionMode: "message",
      conversationRoutingPolicy: "reply_to_origin",
      deliveryChannels: ["conversation"],
      schedule: { dueAt: "2026-03-26T10:00:00.000Z", timezone: "UTC" },
      payload: {
        kind: "message",
        content: [{ type: "text", text: "Reminder" }],
      },
    }, "user-1", "conv-1");

    sinon.assert.calledOnce(taskDefinitionService.createTask as sinon.SinonStub);
    expect((taskDefinitionService.createTask as sinon.SinonStub).firstCall.args).to.deep.equal([
      "user-1",
      {
        executionMode: "message",
        conversationRoutingPolicy: "reply_to_origin",
        deliveryChannels: ["conversation"],
        schedule: { dueAt: "2026-03-26T10:00:00.000Z", timezone: "UTC" },
        payload: {
          kind: "message",
          content: [{ type: "text", text: "Reminder" }],
        },
      },
      { conversationId: "conv-1" },
    ]);
  });

  it("accepts text-only AI tool payload content and forwards it for service-side normalization", async () => {
    const taskDefinitionService = {
      createTask: sinon.stub().resolves({ id: "task-1" }),
      getTask: sinon.stub(),
      listTasks: sinon.stub(),
      updateTask: sinon.stub(),
      pauseTask: sinon.stub(),
      resumeTask: sinon.stub(),
      cancelTask: sinon.stub(),
      deleteTask: sinon.stub(),
      listExecutions: sinon.stub(),
      getExecution: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<TaskDefinitionService>;

    const tool = new ScheduledTaskTool(taskDefinitionService);
    const mappings = tool.getFunctionMappings();

    await mappings.create_scheduled_task({
      executionMode: "message",
      deliveryChannels: ["conversation"],
      schedule: { dueAt: "2026-03-26T10:00:00.000Z", timezone: "UTC" },
      payload: {
        kind: "message",
        content: [{ text: "Reminder" }],
      },
    }, "user-1", "conv-1");

    sinon.assert.calledOnce(taskDefinitionService.createTask as sinon.SinonStub);
    expect((taskDefinitionService.createTask as sinon.SinonStub).firstCall.args).to.deep.equal([
      "user-1",
      {
        executionMode: "message",
        deliveryChannels: ["conversation"],
        schedule: { dueAt: "2026-03-26T10:00:00.000Z", timezone: "UTC" },
        payload: {
          kind: "message",
          content: [{ text: "Reminder" }],
        },
      },
      { conversationId: "conv-1" },
    ]);
  });

  it("passes injected conversation context into updateTask while keeping ids out of the payload", async () => {
    const taskDefinitionService = {
      createTask: sinon.stub(),
      getTask: sinon.stub(),
      listTasks: sinon.stub(),
      updateTask: sinon.stub().resolves({ id: "task-1" }),
      pauseTask: sinon.stub(),
      resumeTask: sinon.stub(),
      cancelTask: sinon.stub(),
      deleteTask: sinon.stub(),
      listExecutions: sinon.stub(),
      getExecution: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<TaskDefinitionService>;

    const tool = new ScheduledTaskTool(taskDefinitionService);
    const mappings = tool.getFunctionMappings();

    await mappings.update_scheduled_task({
      taskId: "task-1",
      conversationRoutingPolicy: "dedicated_conversation",
      deliveryChannels: ["conversation", "websocket"],
    }, "user-1", "conv-1");

    sinon.assert.calledOnce(taskDefinitionService.updateTask as sinon.SinonStub);
    expect((taskDefinitionService.updateTask as sinon.SinonStub).firstCall.args).to.deep.equal([
      "task-1",
      "user-1",
      {
        conversationRoutingPolicy: "dedicated_conversation",
        deliveryChannels: ["conversation", "websocket"],
        schedule: undefined,
        payload: undefined,
      },
      { conversationId: "conv-1" },
    ]);
  });

  it("publishes create schema guidance requiring exactly one schedule timing mode", () => {
    const createSchema = scheduledTaskToolSchemas.create_scheduled_task;

    expect(createSchema?.parameters?.properties.schedule).to.deep.include({
      description: "Provide exactly one of recurrenceRule, relative, localDateTime, or dueAt.",
    });
    expect(createSchema?.parameters?.properties.schedule.oneOf).to.deep.equal([
      { required: ["recurrenceRule"], description: "Use for recurring schedules. Also provide timezone." },
      { required: ["relative"], description: "Use for delays like 'in 3 minutes'. Timezone is optional." },
      { required: ["localDateTime", "timezone"], description: "Use for explicit local wall-clock times. Timezone is required." },
      { required: ["dueAt"], description: "Use for an exact absolute instant. Timezone is optional." },
    ]);
  });
});
