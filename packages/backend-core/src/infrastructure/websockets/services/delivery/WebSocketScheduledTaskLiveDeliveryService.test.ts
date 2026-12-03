import { expect } from "chai";
import sinon from "sinon";
import type { Message } from "../../../../core/domain/models/messages/Message.js";
import { WebSocketConnectionContextStore } from "../../store/WebSocketConnectionContextStore.js";
import { WebSocketScheduledTaskLiveDeliveryService } from "./WebSocketScheduledTaskLiveDeliveryService.js";

const message: Message = {
  id: "message-1",
  role: "assistant",
  content: [{ type: "text", text: "Scheduled hello" }],
  timestamp: new Date("2026-03-25T12:00:00.000Z"),
  conversationId: "conv-1",
};

describe("WebSocketScheduledTaskLiveDeliveryService", () => {
  afterEach(() => sinon.restore());

  it("delivers ordinary conversations through matching user sockets", async () => {
    const harness = createHarness();
    harness.contextStore.set("conn-1", {
      socket: {
        connectionId: "conn-1",
        conversationId: "conv-1",
        platform: "web",
        userId: "user-1",
        route: "chat",
        send: sinon.stub(),
        on: sinon.stub(),
        close: sinon.stub(),
      },
    });

    const result = await harness.service.deliver(createRequest());

    expect(result).to.deep.equal({ delivered: true, outcome: "delivered" });
    sinon.assert.calledOnce(harness.mediator.sendMessageToClient);
    sinon.assert.notCalled(harness.botRouter.invoke);
  });

  it("routes a bound bot conversation through the acknowledged receiver", async () => {
    const harness = createHarness();
    harness.conversations.getInternalConversationRoute.resolves(botRoute("discord"));
    harness.botRouter.isConnected.resolves(true);
    harness.botRouter.invoke.resolves({ id: "attempt-1", ok: true, result: { outcome: "delivered" } });

    const result = await harness.service.deliver(createRequest());

    expect(result).to.deep.equal({ delivered: true, outcome: "delivered" });
    sinon.assert.calledOnceWithMatch(harness.botRouter.invoke, {
      targetId: "service-1:discord_bot",
      action: "scheduled_delivery.deliver",
      idempotencyKey: "attempt-1:1",
      payload: {
        version: 1,
        deliveryId: "attempt-1",
        conversationId: "conv-1",
        sourceConversationId: "channel-1",
        text: "Scheduled hello",
      },
    });
  });

  it("delivers only final text and never exposes stored reasoning", async () => {
    const harness = createHarness();
    harness.conversations.getInternalConversationRoute.resolves(botRoute("discord"));
    harness.botRouter.isConnected.resolves(true);
    harness.botRouter.invoke.resolves({ id: "attempt-1", ok: true, result: { outcome: "delivered" } });
    const messageWithReasoning: Message = {
      ...message,
      content: [
        { type: "reasoning_text", text: "Hidden analysis" },
        { type: "text", text: "Visible result" },
      ],
    };

    await harness.service.deliver(createRequest(messageWithReasoning));

    sinon.assert.calledOnceWithMatch(harness.botRouter.invoke, {
      payload: { text: "Visible result" },
    });
  });

  it("preserves explicit retryable and unknown bot outcomes", async () => {
    const harness = createHarness();
    harness.conversations.getInternalConversationRoute.resolves(botRoute("slack"));
    harness.botRouter.isConnected.resolves(true);
    harness.botRouter.invoke.onFirstCall().resolves({
      id: "attempt-1",
      ok: false,
      error: { code: "platform_unavailable", retryable: true, outcome: "not_sent" },
    });
    harness.botRouter.invoke.onSecondCall().resolves({
      id: "attempt-1",
      ok: false,
      error: { code: "acknowledgement_lost", retryable: false, outcome: "unknown" },
    });

    expect(await harness.service.deliver(createRequest())).to.deep.equal({
      delivered: false,
      outcome: "retryable_failure",
      errorCode: "platform_unavailable",
    });
    expect(await harness.service.deliver(createRequest(message, 2))).to.deep.equal({
      delivered: false,
      outcome: "outcome_unknown",
      errorCode: "acknowledgement_lost",
    });
    const firstInvocation = harness.botRouter.invoke.firstCall.args[0];
    const secondInvocation = harness.botRouter.invoke.secondCall.args[0];
    expect(firstInvocation.idempotencyKey).to.equal("attempt-1:1");
    expect(secondInvocation.idempotencyKey).to.equal("attempt-1:2");
    expect(firstInvocation.payload.deliveryId).to.equal("attempt-1");
    expect(secondInvocation.payload.deliveryId).to.equal("attempt-1");
  });

  it("binds an unambiguous legacy bot conversation exactly once", async () => {
    const harness = createHarness();
    harness.conversations.getInternalConversationRoute.resolves({ ...botRoute("telegram"), sourceServiceUserId: null });
    harness.users.getActiveBotServiceUserIds.resolves(["service-1"]);
    harness.botRouter.isConnected.resolves(true);
    harness.conversationRepository.bindSourceServiceIfUnbound.resolves(true);
    harness.botRouter.invoke.resolves({ id: "attempt-1", ok: true, result: { outcome: "delivered" } });

    const result = await harness.service.deliver(createRequest());

    expect(result.delivered).to.equal(true);
    sinon.assert.calledOnceWithExactly(
      harness.conversationRepository.bindSourceServiceIfUnbound,
      "conv-1",
      "service-1",
    );
  });

  it("skips ambiguous legacy bot receivers without sending", async () => {
    const harness = createHarness();
    harness.conversations.getInternalConversationRoute.resolves({ ...botRoute("discord"), sourceServiceUserId: null });
    harness.users.getActiveBotServiceUserIds.resolves(["service-1", "service-2"]);
    harness.botRouter.isConnected.resolves(true);

    const result = await harness.service.deliver(createRequest());

    expect(result).to.deep.equal({
      delivered: false,
      outcome: "skipped",
      skippedReason: "No unambiguous Bot Service receiver is bound to the Conversation",
    });
    sinon.assert.notCalled(harness.botRouter.invoke);
  });
});

function botRoute(source: "discord" | "slack" | "telegram") {
  return {
    userId: "user-1",
    model: "test/model",
    source,
    sourceConversationId: "channel-1",
    sourceServiceUserId: "service-1",
  };
}

function createRequest(requestMessage: Message = message, deliveryAttemptNumber = 1) {
  return {
    deliveryAttemptId: "attempt-1",
    deliveryAttemptNumber,
    taskDefinitionId: "task-1",
    userId: "user-1",
    conversationId: "conv-1",
    message: requestMessage,
    preferredChannels: ["websocket" as const],
  };
}

function createHarness() {
  const logger = { warn: sinon.stub() };
  const config = { getNumber: sinon.stub().returns(15_000) };
  const conversations = {
    getInternalConversationRoute: sinon.stub().resolves({ userId: "user-1", model: "test/model" }),
  };
  const conversationRepository = { bindSourceServiceIfUnbound: sinon.stub() };
  const taskDefinitions = { getById: sinon.stub().resolves(null) };
  const users = { getActiveBotServiceUserIds: sinon.stub().resolves([]) };
  const botRouter = { isConnected: sinon.stub().resolves(false), invoke: sinon.stub() };
  const contextStore = new WebSocketConnectionContextStore();
  const mediator = { sendMessageToClient: sinon.stub().resolves() };
  return {
    conversations,
    conversationRepository,
    users,
    botRouter,
    contextStore,
    mediator,
    service: new WebSocketScheduledTaskLiveDeliveryService(
      logger as any,
      config as any,
      conversations as any,
      conversationRepository as any,
      taskDefinitions as any,
      users as any,
      botRouter as any,
      contextStore,
      mediator as any,
    ),
  };
}
