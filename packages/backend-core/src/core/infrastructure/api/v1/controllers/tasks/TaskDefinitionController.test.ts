import { expect } from "chai";
import { createRequest, createResponse } from "node-mocks-http";
import sinon from "sinon";
import type { TaskDefinitionService } from "../../../../../application/services/tasks/TaskDefinitionService.js";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { TaskDefinitionController } from "./TaskDefinitionController.js";

describe("TaskDefinitionController", () => {
  it("passes the authenticated Conversation context separately from the task definition", async () => {
    const createTask = sinon.stub().resolves({
      id: "task-1",
      userId: "user-1",
      triggerType: "schedule",
      executionMode: "message",
      status: "active",
      conversationRoutingPolicy: "reply_to_origin",
      deliveryChannels: ["websocket"],
      schedule: { dueAt: new Date("2026-08-15T23:00:00.000Z"), timezone: "UTC" },
      payload: { kind: "message", content: [{ type: "text", text: "hello" }] },
      nextTriggerAt: new Date("2026-08-15T23:00:00.000Z"),
      createdAt: new Date("2026-08-15T22:00:00.000Z"),
      updatedAt: new Date("2026-08-15T22:00:00.000Z"),
      version: 1,
    });
    const service = { createTask } as unknown as TaskDefinitionService;
    const logger = { error: sinon.stub() } as unknown as LoggerService;
    const controller = new TaskDefinitionController(service, logger);
    const request = createRequest({
      method: "POST",
      userId: "user-1",
      body: {
        conversationId: "f55a36dc-b22f-471a-93f8-a0881cda3a01",
        executionMode: "message",
        conversationRoutingPolicy: "reply_to_origin",
        deliveryChannels: ["websocket"],
        schedule: { dueAt: "2026-08-15T23:00:00.000Z" },
        payload: { kind: "message", content: [{ type: "text", text: "hello" }] },
      },
    });
    const response = createResponse();

    await controller.createTask(request as any, response as any);

    expect(response.statusCode).to.equal(201);
    sinon.assert.calledOnce(createTask);
    const [userId, input, context] = createTask.firstCall.args;
    expect(userId).to.equal("user-1");
    expect(input).to.include({ executionMode: "message" });
    expect(input).not.to.have.property("conversationId");
    expect(context).to.deep.equal({
      conversationId: "f55a36dc-b22f-471a-93f8-a0881cda3a01",
    });
  });
});
