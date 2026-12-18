import assert from "node:assert/strict";
import { expect } from "chai";
import sinon from "sinon";
import { WebsocketRealtimeCommand } from "./WebsocketRealtimeCommand.js";
import { SpeechAppService } from "../../../../core/application/services/media/SpeechAppService.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { SpeechAppServiceImpl } from "../../../../core/application/services/media/SpeechAppServiceImpl.js";
import { WebSocketConnectionContextStore } from "../../store/WebSocketConnectionContextStore.js";
import { WebSocketHandlerContext } from "../../base/contexts/WebsocketHandlerContext.js";
import { SocketWrapper } from "../../../../shared/types/SocketWrapper.js";

function createSocket(overrides: Partial<SocketWrapper> = {}): SocketWrapper {
  return {
    connectionId: overrides.connectionId ?? "conn-1",
    route: overrides.route ?? "realtime",
    platform: overrides.platform ?? "openai",
    userId: overrides.userId ?? "user-1",
    send: overrides.send ?? (() => {}),
    on: overrides.on ?? (() => {}),
    close: overrides.close ?? (() => {}),
    ...overrides,
  } as SocketWrapper;
}

function createJsonContext(socket: SocketWrapper, data: unknown): WebSocketHandlerContext {
  return {
    message: { data },
    socket,
    messageType: "json",
    connectionId: socket.connectionId,
    conversationId: socket.conversationId,
  } as WebSocketHandlerContext;
}

describe("WebsocketRealtimeCommand", () => {
  let speechAppService: sinon.SinonStubbedInstance<SpeechAppService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let contextStore: WebSocketConnectionContextStore;
  let command: WebsocketRealtimeCommand;

  beforeEach(() => {
    speechAppService = sinon.createStubInstance(SpeechAppServiceImpl);
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    contextStore = new WebSocketConnectionContextStore();
    command = new WebsocketRealtimeCommand(speechAppService, loggerService, contextStore);
  });

  it("stores realtime config and acknowledges realtime.configure", async () => {
    const socket = createSocket();
    contextStore.set(socket.connectionId, { socket });
    speechAppService.openConnectionToProvider.resolves({
      instructions: "hydrated instructions",
      conversationHistory: [],
      timelineReplay: { items: [], latest: null },
    });

    const result = await command.execute(createJsonContext(socket, {
      type: "realtime.configure",
      payload: {
        instructions: "Be concise",
        tools: [{ name: "open_url" }],
        useAudio: true,
      },
    }));

    expect(result).to.deep.equal({
      type: "realtime.configured",
      data: {
        platform: "openai",
        useAudio: true,
        hasCustomInstructions: true,
        toolCount: 1,
        voice: null,
        resume: {
          mode: "history_rehydrated",
          activeSessionReconnected: false,
          replayedMessageCount: 0,
          latestTimelineItemId: null,
          latestTurnId: null,
          latestEntryId: null,
        },
      },
    });
    expect(contextStore.get(socket.connectionId)?.realtimeConfig).to.deep.equal({
      instructions: "Be concise",
      useUserInstructions: undefined,
      tools: [{ name: "open_url" }],
      useAudio: true,
      model: undefined,
      voice: undefined,
    });
    sinon.assert.calledOnceWithExactly(
      speechAppService.openConnectionToProvider,
      socket.connectionId,
      "openai",
      "user-1",
      undefined,
      {
        instructions: "Be concise",
        useUserInstructions: undefined,
        tools: [{ name: "open_url" }],
        useAudio: true,
        model: undefined,
        voice: undefined,
      },
      undefined,
    );
  });

  it("rejects audio before realtime.configure", async () => {
    const socket = createSocket();
    contextStore.set(socket.connectionId, { socket });

    const result = await command.execute({
      message: { data: new Uint8Array([1, 2, 3]) },
      socket,
      messageType: "audio",
      connectionId: socket.connectionId,
      conversationId: socket.conversationId,
    } as WebSocketHandlerContext);

    expect(result).to.deep.equal({
      type: "error",
      data: "Realtime session not configured. Send realtime.configure before streaming audio."
    });
    sinon.assert.notCalled(speechAppService.processRealtimeSpeechData);
  });

  it("rejects audio when realtime.configure disables audio", async () => {
    const socket = createSocket();
    contextStore.set(socket.connectionId, {
      socket,
      realtimeConfig: { useAudio: false },
    });

    const result = await command.execute({
      message: { data: new Uint8Array([1, 2, 3]) },
      socket,
      messageType: "audio",
      connectionId: socket.connectionId,
      conversationId: socket.conversationId,
    } as WebSocketHandlerContext);

    expect(result).to.deep.equal({
      type: "error",
      data: "Realtime session is not configured for audio. Send realtime.configure with useAudio set to true before streaming audio."
    });
    sinon.assert.notCalled(speechAppService.processRealtimeSpeechData);
  });

  it("normalizes realtime.configure tools to valid named tool references", async () => {
    const socket = createSocket();
    contextStore.set(socket.connectionId, { socket });
    speechAppService.openConnectionToProvider.resolves({
      instructions: "hydrated instructions",
      conversationHistory: [],
      timelineReplay: { items: [], latest: null },
    });

    await command.execute(createJsonContext(socket, {
      type: "realtime.configure",
      payload: {
        tools: [{ name: " open_url " }, { name: "" }, { id: "bad" }, null],
      },
    }));

    expect(contextStore.get(socket.connectionId)?.realtimeConfig?.tools).to.deep.equal([{ name: "open_url" }]);
    sinon.assert.calledOnceWithExactly(
      speechAppService.openConnectionToProvider,
      socket.connectionId,
      "openai",
      "user-1",
      undefined,
      {
        instructions: undefined,
        useUserInstructions: undefined,
        tools: [{ name: "open_url" }],
        useAudio: true,
        model: undefined,
        voice: undefined,
      },
      undefined,
    );
  });

  it("routes realtime tool approval decisions through the speech app service", async () => {
    const socket = createSocket({ conversationId: "conversation-1" });
    contextStore.set(socket.connectionId, {
      socket,
      realtimeConfig: { useAudio: true },
    });

    const result = await command.execute(createJsonContext(socket, {
      type: "realtime.tool_approval_decision",
      approvalRequestId: "approval-1",
      decision: "approve",
    }));

    expect(result).to.deep.equal({
      type: "realtime.tool_approval_decision.accepted",
      data: {
        approvalRequestId: "approval-1",
        decision: "approve",
      },
    });
    sinon.assert.calledOnceWithExactly(
      speechAppService.submitRealtimeToolApprovalDecision,
      socket.connectionId,
      "openai",
      {
        approvalRequestId: "approval-1",
        decision: "approve",
        userId: "user-1",
        conversationId: "conversation-1",
        source: "ui",
      }
    );
  });

  it("rejects realtime tool approval decisions before realtime.configure", async () => {
    const socket = createSocket();
    contextStore.set(socket.connectionId, { socket });

    const result = await command.execute(createJsonContext(socket, {
      type: "realtime.tool_approval_decision",
      approvalRequestId: "approval-1",
      decision: "reject",
    }));

    expect(result).to.deep.equal({
      type: "error",
      data: "Realtime session not configured. Send realtime.configure before submitting tool approval decisions."
    });
    sinon.assert.notCalled(speechAppService.submitRealtimeToolApprovalDecision);
  });

  it("routes realtime playback continuations through the speech app service", async () => {
    const socket = createSocket({ platform: "xai" });
    contextStore.set(socket.connectionId, {
      socket,
      realtimeConfig: { useAudio: true },
    });

    const result = await command.execute(createJsonContext(socket, {
      type: "realtime.response.continuation.playback_completed",
      continuationId: "continuation-1",
    }));

    expect(result).to.deep.equal({
      type: "realtime.response.continuation.accepted",
      data: {
        continuationId: "continuation-1",
      },
    });
    sinon.assert.calledOnceWithExactly(
      speechAppService.continueRealtimeResponseAfterClientPlayback,
      socket.connectionId,
      "xai",
      "continuation-1"
    );
  });

  it("forwards playback cancellation for the socket owner without submitting text or approvals", async () => {
    const socket = createSocket({ platform: "xai" });
    contextStore.set(socket.connectionId, { socket, realtimeConfig: { useAudio: true } });
    const result = await command.execute(createJsonContext(socket, {
      type: "realtime.response.continuation.playback_cancelled",
      continuationId: "interrupted",
      connectionId: "unrelated",
      platform: "openai",
    }));

    expect(result).to.deep.equal({
      type: "realtime.response.continuation.accepted",
      data: { continuationId: "interrupted" },
    });
    sinon.assert.calledOnceWithExactly(
      speechAppService.continueRealtimeResponseAfterClientPlayback, socket.connectionId, "xai", "interrupted", true
    );
    sinon.assert.notCalled(speechAppService.processRealtimeTextData);
    sinon.assert.notCalled(speechAppService.submitRealtimeToolApprovalDecision);
  });

  it("rejects unconfigured or malformed cancellation receipts", async () => {
    const socket = createSocket({ platform: "xai" });
    const type = "realtime.response.continuation.playback_cancelled";
    contextStore.set(socket.connectionId, { socket });
    expect(await command.execute(createJsonContext(socket, { type, continuationId: "early" }))).to.include({ type: "error" });
    contextStore.set(socket.connectionId, { socket, realtimeConfig: { useAudio: true } });
    for (const continuationId of [undefined, "", "   ", 7]) {
      expect(await command.execute(createJsonContext(socket, { type, continuationId }))).to.include({ type: "error" });
    }
    sinon.assert.notCalled(speechAppService.continueRealtimeResponseAfterClientPlayback);
    sinon.assert.notCalled(speechAppService.processRealtimeTextData);
  });

  it("rejects realtime playback continuations before realtime.configure", async () => {
    const socket = createSocket({ platform: "xai" });
    contextStore.set(socket.connectionId, { socket });

    const result = await command.execute(createJsonContext(socket, {
      type: "realtime.response.continuation.playback_completed",
      continuationId: "continuation-1",
    }));

    expect(result).to.deep.equal({
      type: "error",
      data: "Realtime session not configured. Send realtime.configure before continuing realtime responses."
    });
    sinon.assert.notCalled(speechAppService.continueRealtimeResponseAfterClientPlayback);
  });

  it("reports active realtime session resume details when reconnecting to the same conversation", async () => {
    const previousSocket = createSocket({ connectionId: "conn-old", conversationId: "conversation-1" });
    const socket = createSocket({ connectionId: "conn-new", conversationId: "conversation-1" });
    contextStore.set(previousSocket.connectionId, {
      socket: previousSocket,
      realtimeConfig: { useAudio: true },
    });
    contextStore.set(socket.connectionId, { socket });
    speechAppService.openConnectionToProvider.resolves({
      instructions: "hydrated instructions",
      conversationHistory: [],
      timelineReplay: {
        items: [{
          messageId: "message-1",
          role: "assistant",
          contentItemIds: ["content-1"],
          sessionId: "rt-session-1",
          timelineItemId: "item-assistant-1",
          contentItemId: "content-1",
          turnId: "rt:turn:1",
          entryId: "rt:entry:1",
        }],
        latest: {
          messageId: "message-1",
          role: "assistant",
          contentItemIds: ["content-1"],
          sessionId: "rt-session-1",
          timelineItemId: "item-assistant-1",
          contentItemId: "content-1",
          turnId: "rt:turn:1",
          entryId: "rt:entry:1",
        },
      },
    });

    const result = await command.execute(createJsonContext(socket, {
      type: "realtime.configure",
      payload: { useAudio: true },
    }));

    expect(result).to.deep.include({ type: "realtime.configured" });
    expect((result?.data as any).resume).to.deep.equal({
      mode: "active_session_reconnected",
      activeSessionReconnected: true,
      replayedMessageCount: 1,
      latestTimelineItemId: "item-assistant-1",
      latestTurnId: "rt:turn:1",
      latestEntryId: "rt:entry:1",
    });
  });
  it("does not restore configuration after the connection is cancelled", async () => {
    const controller = new AbortController();
    const socket = createSocket({ abortSignal: controller.signal });
    contextStore.set(socket.connectionId, { socket });
    let rejectOpening!: (reason: Error) => void;
    speechAppService.openConnectionToProvider.returns(new Promise((_, reject) => { rejectOpening = reject; }));
    const opening = command.execute(createJsonContext(socket, { type: "realtime.configure", payload: {} }));
    const rejected = assert.rejects(opening, /cancelled setup/);

    controller.abort();
    contextStore.remove(socket.connectionId);
    rejectOpening(new Error("cancelled setup"));
    await rejected;

    expect(contextStore.get(socket.connectionId)).to.be.undefined;
    await assert.rejects(command.execute(createJsonContext(socket, { type: "realtime.configure", payload: {} })), /aborted/);
    sinon.assert.calledOnce(speechAppService.openConnectionToProvider);
  });

});
