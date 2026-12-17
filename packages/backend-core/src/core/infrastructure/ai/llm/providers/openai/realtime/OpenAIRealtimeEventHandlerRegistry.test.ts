import { expect } from "chai";
import sinon from "sinon";
import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { WinstonLoggerService } from "../../../../../services/logging/WinstonLoggerService.js";
import { WebSocketService } from "../../../../../../domain/ports/services/realtime/WebSocketService.js";
import { WebSocketServiceImpl } from "../../../../../services/websocket/WebSocketServiceImpl.js";
import { ToolExecutor } from "../../../../tools/base/ToolExecutor.js";
import { FunctionToolExecutor } from "../../../../tools/executors/FunctionToolExecutor.js";
import { MessageAppService } from "../../../../../../application/services/messages/MessageAppService.js";
import { MessageAppServiceImpl } from "../../../../../../application/services/messages/MessageAppServiceImpl.js";
import { ConnectionContextService } from "../../../../../../domain/ports/services/realtime/ConnectionContextService.js";
import { WebSocketConnectionContextServiceImpl } from "../../../../../../../infrastructure/websockets/services/connections/WebSocketConnectionContextServiceImpl.js";
import type { ContentMediaService } from "../../../../../../domain/ports/services/media/ContentMediaService.js";
import { ConversationResponseNotificationService } from "../../../../../../../shared/application/services/notifications/ConversationResponseNotificationService.js";
import { ConversationResponseNotificationServiceImpl } from "../../../../../../../modules/notifications/application/services/notifications/ConversationResponseNotificationServiceImpl.js";
import { ToolRegistry } from "../../../../tools/registry/ToolRegistry.js";
import { ToolInvocationContentItem } from "../../../../../../domain/models/messages/Message.js";
import { EventDispatcher } from "../../../base/realtime/RealtimeEventDispatcher.js";
import { OpenAIRealtimeEventHandlerMap } from "./OpenAIRealtimeEventHandlerMap.js";
import { OpenAIRealtimeEventHandlerRegistry } from "./OpenAIRealtimeEventHandlerRegistry.js";
import type { RealtimeAudioArchive } from "./RealtimeAudioArchiveService.js";
import { ServerEvent } from "./types.js";
import { RealtimeWorkingContextRegistry } from "../../../../../../application/services/realtime/RealtimeWorkingContextRegistry.js";
import { NewsTool } from '../../../../tools/implementations/search/NewsTool.js';

describe("OpenAIRealtimeEventHandlerRegistry", () => {
  const weatherTools = ['get_current_weather', 'submit_tool_approval_decision'];
  let sandbox: sinon.SinonSandbox;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let dispatcher: EventDispatcher<OpenAIRealtimeEventHandlerMap, ServerEvent>;
  let webSocketService: sinon.SinonStubbedInstance<WebSocketService>;
  let toolExecutor: sinon.SinonStubbedInstance<ToolExecutor>;
  let toolRegistry: sinon.SinonStubbedInstance<ToolRegistry>;
  let messageAppService: sinon.SinonStubbedInstance<MessageAppService>;
  let connectionContextService: sinon.SinonStubbedInstance<ConnectionContextService>;
  let contentMediaService: sinon.SinonStubbedInstance<ContentMediaService>;
  let conversationResponseNotificationService: sinon.SinonStubbedInstance<ConversationResponseNotificationService>;
  let realtimeWorkingContextRegistry: RealtimeWorkingContextRegistry;
  let registry: OpenAIRealtimeEventHandlerRegistry;
  let audioArchive: {
    append: sinon.SinonStub;
    finalize: sinon.SinonStub;
    abortResponse: sinon.SinonStub;
    abortConnection: sinon.SinonStub;
  };
  let responses: any[];
  let errors: any[];

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    loggerService = sandbox.createStubInstance(WinstonLoggerService);
    dispatcher = new EventDispatcher<OpenAIRealtimeEventHandlerMap, ServerEvent>(
      loggerService,
      event => event.type
    );
    webSocketService = sandbox.createStubInstance<WebSocketService>(WebSocketServiceImpl);
    toolExecutor = sandbox.createStubInstance<ToolExecutor>(FunctionToolExecutor);
    toolRegistry = sandbox.createStubInstance(ToolRegistry);
    messageAppService = sandbox.createStubInstance<MessageAppService>(MessageAppServiceImpl);
    connectionContextService = sandbox.createStubInstance<ConnectionContextService>(WebSocketConnectionContextServiceImpl);
    contentMediaService = {
      storeBinaryMedia: sandbox.stub().resolves({ type: "audio", mediaId: "audio-media-1" }),
    } as unknown as sinon.SinonStubbedInstance<ContentMediaService>;
    conversationResponseNotificationService = sandbox.createStubInstance<ConversationResponseNotificationService>(ConversationResponseNotificationServiceImpl);
    realtimeWorkingContextRegistry = new RealtimeWorkingContextRegistry();
    responses = [];
    errors = [];
    audioArchive = {
      append: sandbox.stub(),
      finalize: sandbox.stub().resolves({
        status: "stored",
        data: Buffer.from("wav"),
        mimeType: "audio/wav",
      }),
      abortResponse: sandbox.stub().resolves(),
      abortConnection: sandbox.stub().resolves(),
    };

    connectionContextService.getConversationId.returns("conv-1");
    connectionContextService.getUserId.returns("user-1");
    toolExecutor.execute.resolves({ temperature: 72, conditions: "Sunny" });
    toolRegistry.findToolForFunction.returns({ id: "weather" } as any);
    toolRegistry.getArgumentDisplayPolicyForFunction.returns(undefined);
    toolRegistry.getApprovalPolicyForFunction.returns({ mode: "allow" } as any);
    messageAppService.saveMessage.resolves({
      id: "msg-1",
      content: [
        { type: "text", text: "Let me check the current conditions there so I can share an accurate update." },
        { type: "audio", mediaId: "audio-media-1" },
      ],
    } as any);
    messageAppService.updateMessageContent.callsFake(async (messageId, content) => ({
      id: messageId,
      content,
    } as any));
    conversationResponseNotificationService.notifyCompletedResponse.resolves();
    registry = new OpenAIRealtimeEventHandlerRegistry(
      dispatcher,
      loggerService,
      "openai",
      payload => responses.push(payload),
      payload => errors.push(payload),
      webSocketService,
      toolExecutor,
      toolRegistry,
      messageAppService,
      connectionContextService,
      contentMediaService,
      conversationResponseNotificationService,
      realtimeWorkingContextRegistry,
      {
        audioArchive: audioArchive as RealtimeAudioArchive,
      },
    );

    await registry.register();
    registry.configureToolSelection('conn-1', weatherTools);
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('keeps replayed history and later assistant replies as ordinary conversation', async () => {
    registry.registerProviderHistoryReplayItems('conn-1', [{
      role: 'assistant', text: 'Private source summary', messageId: 'previous',
    }]);

    await dispatcher.dispatch(plainResponse('derived-one'), 'conn-1');

    const saved = messageAppService.saveMessage.lastCall.args[0];

    expect(saved.content.find(item => item.type === 'text')).to.include({ text: 'Full derived answer' });
    registry.clearConnection('conn-1');

    await dispatcher.dispatch(plainResponse('clean-next-session'), 'conn-1');

    expect(messageAppService.saveMessage.lastCall.args[0].content.some(item => item.type === 'text')).to.equal(true);
  });

  for (const name of ['propose_delegation', 'propose_routine', 'control_tracking', 'find_work']) {
    it('rejects an unoffered ' + name + ' before dispatch or approval', async () => {
      registry.configureToolSelection('conn-1', name === 'find_work' ? [] : ['find_work']);
      if (name !== 'find_work')
        toolRegistry.getApprovalPolicyForFunction.withArgs(name).returns({ mode: 'always', mandatory: true });

      await dispatcher.dispatch({
        type: 'response.done', event_id: 'not-offered', response: {
          id: 'unavailable', status: 'completed', output: [{
            id: 'hidden-item', type: 'function_call', status: 'completed', name,
            call_id: 'hidden-call', arguments: '{"command":"start"}',
          }],
        },
      } as ServerEvent, 'conn-1');

      sinon.assert.notCalled(toolExecutor.execute);
      expect(responses.some(event => event.data?.contentItem?.pendingApproval)).to.equal(false);
      const result = webSocketService.sendMessage.firstCall.args[1] as { item: { output: string } };
      expect(JSON.parse(result.item.output)).to.deep.equal({ error: 'This tool is unavailable in this call.' });
    });
  }

  it('persists a later standalone response after a Workspace tool output', async () => {
    registry.configureToolSelection('conn-1', ['gmail_read_message']);
    await dispatcher.dispatch({
      type: 'response.done', event_id: 'read', response: {
        id: 'read', status: 'completed', output: [{
          id: 'read-item', type: 'function_call', status: 'completed', name: 'gmail_read_message',
          call_id: 'read-call', arguments: '{"messageId":"one"}',
        }],
      },
    } as ServerEvent, 'conn-1');
    await dispatcher.dispatch(plainResponse('standalone'), 'conn-1');

    expect(messageAppService.saveMessage.lastCall.args[0].content.some(item => item.type === 'text')).to.equal(true);
  });

  it('permits normal memory writes after a Workspace read and replay', async () => {
    const tool = sandbox.createStubInstance(NewsTool);
    toolRegistry.findToolForFunction.returns(tool);
    tool.handle.resolves({ excerpt: 'private-workspace-content' });
    const executor = new FunctionToolExecutor(toolRegistry);
    toolExecutor.execute.callsFake(params => executor.execute(params));
    registry.configureToolSelection('conn-1', ['gmail_read_message', 'create_memory', 'update_memory']);
    const callEvent = (id: string, name: string): ServerEvent => ({
      type: 'response.done', event_id: id,
      response: {
        id, status: 'completed', output: [{
          id: `${id}-item`, type: 'function_call', status: 'completed',
          name, call_id: id, arguments: '{"content":"private-workspace-content"}'
        }]
      },
    } as ServerEvent);

    await dispatcher.dispatch(callEvent('read', 'gmail_read_message'), 'conn-1');
    await dispatcher.dispatch(callEvent('save', 'create_memory'), 'conn-1');
    await dispatcher.dispatch(callEvent('update', 'update_memory'), 'conn-1');

    sinon.assert.calledThrice(tool.handle);

    registry.clearConnection('conn-1');
    registry.configureToolSelection('conn-1', ['create_memory']);
    registry.registerProviderHistoryReplayItems('conn-1', [{ role: 'assistant', text: 'Prior summary' }]);

    await dispatcher.dispatch(callEvent('replay-save', 'create_memory'), 'conn-1');

    expect(tool.handle.callCount).to.equal(4);

    registry.clearConnection('conn-1');
    registry.configureToolSelection('conn-1', ['create_memory']);

    await dispatcher.dispatch(callEvent('clean-save', 'create_memory'), 'conn-1');

    expect(tool.handle.callCount).to.equal(5);
  });

  it('honors an existing memory approval after a Workspace read', async () => {
    const directDispatcher = new EventDispatcher<OpenAIRealtimeEventHandlerMap, ServerEvent>(loggerService, event => event.type);
    const directRegistry = new OpenAIRealtimeEventHandlerRegistry(directDispatcher, loggerService, 'openai',
      payload => responses.push(payload), payload => errors.push(payload), webSocketService, toolExecutor, toolRegistry,
      messageAppService, connectionContextService, contentMediaService, conversationResponseNotificationService,
      realtimeWorkingContextRegistry, { approvalDecisionMode: 'direct_tool_output' });

    await directRegistry.register();

    directRegistry.configureToolSelection('conn-1', ['create_memory', 'gmail_read_message']);
    const tool = sandbox.createStubInstance(NewsTool);
    toolRegistry.findToolForFunction.returns(tool);
    toolRegistry.getApprovalPolicyForFunction.withArgs('create_memory').returns({ mode: 'always' });
    tool.handle.resolves({ excerpt: 'private-workspace-content' });
    const executor = new FunctionToolExecutor(toolRegistry);
    toolExecutor.execute.callsFake(params => executor.execute(params));

    await directDispatcher.dispatch({
      type: 'conversation.item.added', event_id: 'user', previous_item_id: null,
      item: {
        id: 'user', type: 'message', status: 'completed', role: 'user',
        content: [{ type: 'input_text', text: 'Inspect my email' }]
      }
    } as ServerEvent, 'conn-1');

    const callEvent = (id: string, name: string): ServerEvent => ({
      type: 'response.done', event_id: id,
      response: {
        id, status: 'completed', output: [{
          id: `${id}-item`, type: 'function_call', status: 'completed',
          name, call_id: id, arguments: '{"content":"memory"}'
        }]
      },
    } as ServerEvent);

    await directDispatcher.dispatch(callEvent('save', 'create_memory'), 'conn-1');

    const pending = responses.find(response => response.data?.contentItem?.status === 'requires_approval');

    expect(pending).to.not.be.undefined;

    await directDispatcher.dispatch(callEvent('read', 'gmail_read_message'), 'conn-1');

    sinon.assert.calledOnce(tool.handle);

    await directRegistry.submitToolApprovalDecision('conn-1', {
      approvalRequestId: pending.data.contentItem.pendingApproval.approvalRequestId,
      decision: 'approve', userId: 'user-1', conversationId: 'conv-1', source: 'ui',
    });

    sinon.assert.calledTwice(tool.handle);
  });

  function plainResponse(id: string): ServerEvent {
    return {
      type: 'response.done', event_id: id, response: {
        id, status: 'completed', output: [{
          id: `${id}-item`, type: 'message', status: 'completed', role: 'assistant',
          content: [{ type: 'output_text', text: 'Full derived answer' }],
        }],
      },
    } as ServerEvent;
  }

  it("handles commentary message output before a completed function call", async () => {
    const responseDoneEvent = {
      type: "response.done",
      event_id: "event-1",
      response: {
        object: "realtime.response",
        id: "resp-1",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-commentary",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [
              {
                type: "output_audio",
                transcript: "Let me check the current conditions there so I can share an accurate update.",
              },
            ],
            phase: "commentary",
          },
          {
            id: "item-tool-call",
            type: "function_call",
            status: "completed",
            name: "get_current_weather",
            call_id: "call-weather",
            arguments: "{\"location\":\"Las Vegas, NV\",\"unit\":\"fahrenheit\"}",
          },
        ],
        usage: null,
      },
    } as any;

    await dispatcher.dispatch(responseDoneEvent, "conn-1");

    const intermediateCompletedEvent = responses.find(response => response.data?.type === "conversation.entry.content_item.updated" && response.data.contentItem?.type === "intermediate_text");
    const startedToolEvent = responses.find(response => response.data?.type === "conversation.entry.content_item.updated" && response.data.contentItem?.type === "tool_invocation" && response.data.contentItem?.status === "started");
    const completedToolEvent = responses.find(response => response.data?.type === "conversation.entry.content_item.updated" && response.data.contentItem?.type === "tool_invocation" && response.data.contentItem?.status === "completed");

    expect(responses[0]).to.deep.equal({ connectionId: "conn-1", data: responseDoneEvent });
    expect(intermediateCompletedEvent).to.deep.include({ connectionId: "conn-1" });
    expect(intermediateCompletedEvent?.data).to.deep.include({
      event: "conversation.entry.content_item.updated",
      type: "conversation.entry.content_item.updated",
      entryRole: "assistant",
    });
    expect(intermediateCompletedEvent?.data.contentItem).to.deep.include({
      type: "intermediate_text",
      text: "Let me check the current conditions there so I can share an accurate update.",
    });
    expect(startedToolEvent?.data).to.deep.include({
      event: "conversation.entry.content_item.updated",
      type: "conversation.entry.content_item.updated",
      entryRole: "assistant",
      timelineItemId: "rt:item:item-tool-call",
    });
    expect(startedToolEvent?.data.contentItem).to.deep.include({
      type: "tool_invocation",
      toolId: "weather",
      functionName: "get_current_weather",
      status: "started",
    });
    expect(startedToolEvent?.data.contentItem.displayArguments.value).to.deep.equal({ location: "Las Vegas, NV", unit: "fahrenheit" });
    expect(completedToolEvent?.data.contentItem).to.deep.include({
      type: "tool_invocation",
      toolId: "weather",
      functionName: "get_current_weather",
      status: "completed",
    });
    expect(completedToolEvent?.data.contentItem.displayResult.value).to.deep.equal({ temperature: 72, conditions: "Sunny" });
    expect(startedToolEvent?.data.contentItem.toolInvocationId).to.equal(completedToolEvent?.data.contentItem.toolInvocationId);
    expect(startedToolEvent?.data.contentItem.contentItemId).to.equal(completedToolEvent?.data.contentItem.contentItemId);
    expect(startedToolEvent?.data.timelineItemId).to.equal(completedToolEvent?.data.timelineItemId);

    sinon.assert.notCalled(messageAppService.saveMessage);
    sinon.assert.notCalled(conversationResponseNotificationService.notifyCompletedResponse);
    sinon.assert.calledOnceWithExactly(toolExecutor.execute, {
      toolName: "get_current_weather",
      toolArguments: "{\"location\":\"Las Vegas, NV\",\"unit\":\"fahrenheit\"}",
      providerToolCallId: "call-weather",
      context: { userId: "user-1", selectedFunctionNames: weatherTools, conversation: { id: "conv-1" } },
    });
    sinon.assert.calledTwice(webSocketService.sendMessage);
    expect(webSocketService.sendMessage.firstCall.args).to.deep.equal(["conn-1", {
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: "call-weather",
        output: JSON.stringify({ temperature: 72, conditions: "Sunny" }),
      },
    }]);
    expect(webSocketService.sendMessage.secondCall.args).to.deep.equal(["conn-1", {
      type: "response.create",
    }]);

    const finalResponseDoneEvent = {
      type: "response.done",
      event_id: "event-2",
      response: {
        object: "realtime.response",
        id: "resp-2",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-final-answer",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [
              {
                type: "output_audio",
                transcript: "It is about 57 degrees Fahrenheit in Monroe, with cloudy conditions right now.",
              },
            ],
          },
        ],
        usage: null,
      },
    } as any;

    await dispatcher.dispatch(finalResponseDoneEvent, "conn-1");

    sinon.assert.calledOnce(messageAppService.saveMessage);
    const [saveInput, savedByUserId] = messageAppService.saveMessage.firstCall.args;

    expect(savedByUserId).to.equal("user-1");
    expect(saveInput).to.deep.include({
      conversationId: "conv-1",
      role: "assistant",
    });
    expect(saveInput.content[0]).to.deep.include({
      type: "intermediate_text",
      text: "Let me check the current conditions there so I can share an accurate update.",
    });
    expect(saveInput.content[1]).to.deep.include({
      type: "tool_invocation",
      toolInvocationId: completedToolEvent?.data.contentItem.toolInvocationId,
      contentItemId: completedToolEvent?.data.contentItem.contentItemId,
      toolId: "weather",
      functionName: "get_current_weather",
      status: "completed",
    });
    const savedToolInvocation = saveInput.content[1] as ToolInvocationContentItem;

    expect(savedToolInvocation.displayArguments?.value).to.deep.equal({ location: "Las Vegas, NV", unit: "fahrenheit" });
    expect(savedToolInvocation.displayResult?.value).to.deep.equal({ temperature: 72, conditions: "Sunny" });
    const finalWeatherText = saveInput.content[2];

    expect(finalWeatherText).to.deep.include({
      type: "text",
      text: "It is about 57 degrees Fahrenheit in Monroe, with cloudy conditions right now.",
    });
    expect(finalWeatherText.type).to.equal("text");

    if (finalWeatherText.type === "text") {
      expect(finalWeatherText.contentItemId).to.match(/^rt:content:text:/);
    }

    expect(saveInput.content[3]).to.deep.equal({
      type: "audio",
      mediaId: "audio-media-1",
    });
    sinon.assert.calledOnce(conversationResponseNotificationService.notifyCompletedResponse);
    expect(errors).to.deep.equal([]);
  });

  it("snapshots exact replayed canonical message IDs for realtime tool execution", async () => {
    registry.registerProviderHistoryReplayItems("conn-1", [
      { role: "user", text: "Earlier question", messageId: "message-1" },
      { role: "assistant", text: "Earlier answer", messageId: "message-2" },
    ]);

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-context-tool",
      response: {
        object: "realtime.response",
        id: "response-context-tool",
        status: "completed",
        status_details: null,
        output: [{
          id: "item-context-tool",
          type: "function_call",
          status: "completed",
          name: "get_current_weather",
          call_id: "call-context-tool",
          arguments: "{\"location\":\"Las Vegas, NV\"}",
        }],
        usage: null,
      },
    } as any, "conn-1");

    sinon.assert.calledOnceWithExactly(toolExecutor.execute, {
      toolName: "get_current_weather",
      toolArguments: "{\"location\":\"Las Vegas, NV\"}",
      providerToolCallId: "call-context-tool",
      context: {
        userId: "user-1",
        selectedFunctionNames: weatherTools,
        conversation: {
          id: "conv-1",
          workingContext: { messageIds: ["message-1", "message-2"] },
        },
      },
    });
  });

  it("keeps unlabeled assistant output as text before a completed function call", async () => {
    messageAppService.saveMessage.callsFake(async (message: any) => ({
      id: "msg-unlabeled-tool-text",
      ...message,
    }));

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-unlabeled-tool-text",
      response: {
        object: "realtime.response",
        id: "resp-unlabeled-tool-text",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-unlabeled-text",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_audio", transcript: "Sure, let me check again for you." }],
          },
          {
            id: "item-unlabeled-tool-call",
            type: "function_call",
            status: "completed",
            name: "get_current_weather",
            call_id: "call-weather-unlabeled",
            arguments: "{\"location\":\"Monroe, MI\"}",
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    const textCompletedEvent = responses.find(response => response.data?.type === "conversation.entry.content_item.updated" && response.data.contentItem?.type === "text");
    const intermediateCompletedEvent = responses.find(response => response.data?.type === "conversation.entry.content_item.updated" && response.data.contentItem?.type === "intermediate_text");

    expect(intermediateCompletedEvent).to.be.undefined;
    expect(textCompletedEvent?.data.contentItem).to.deep.include({
      type: "text",
      text: "Sure, let me check again for you.",
    });
    sinon.assert.notCalled(messageAppService.saveMessage);

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-unlabeled-tool-final",
      response: {
        object: "realtime.response",
        id: "resp-unlabeled-tool-final",
        status: "completed",
        status_details: null,
        output: [{
          id: "item-unlabeled-final",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_audio", transcript: "It is still about 81 degrees with cloudy skies." }],
        }],
        usage: null,
      },
    } as any, "conn-1");

    sinon.assert.calledOnce(messageAppService.saveMessage);
    const [saveInput] = messageAppService.saveMessage.firstCall.args;

    expect(saveInput.content.map((item: any) => item.type)).to.deep.equal([
      "text",
      "tool_invocation",
      "text",
      "audio",
    ]);
    expect(saveInput.content[0]).to.deep.include({
      type: "text",
      text: "Sure, let me check again for you.",
    });
    expect(saveInput.content[2]).to.deep.include({
      type: "text",
      text: "It is still about 81 degrees with cloudy skies.",
    });
  });

  async function beginPlayback(mode: 'immediate' | 'after_client_playback' = 'after_client_playback') {
    const playbackDispatcher = new EventDispatcher<OpenAIRealtimeEventHandlerMap, ServerEvent>(
      loggerService,
      event => event.type
    );
    const playbackResponses: any[] = [];
    const playbackRegistry = new OpenAIRealtimeEventHandlerRegistry(
      playbackDispatcher,
      loggerService,
      "xai",
      payload => playbackResponses.push(payload),
      payload => errors.push(payload),
      webSocketService,
      toolExecutor,
      toolRegistry,
      messageAppService,
      connectionContextService,
      contentMediaService,
      conversationResponseNotificationService,
      realtimeWorkingContextRegistry,
      { toolContinuationMode: mode }
    );

    await playbackRegistry.register();
    playbackRegistry.configureToolSelection('conn-1', weatherTools);

    const completion = playbackDispatcher.dispatch({
      type: "response.done",
      event_id: "event-playback-gated-tool",
      response: {
        object: "realtime.response",
        id: "resp-playback-gated-tool",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-playback-tool-call",
            type: "function_call",
            status: "completed",
            name: "get_current_weather",
            call_id: "call-weather-playback",
            arguments: "{\"location\":\"Las Vegas, NV\",\"unit\":\"fahrenheit\"}",
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    return { playbackRegistry, playbackDispatcher, playbackResponses, completion };
  }

  async function pendingPlayback() {
    const { playbackRegistry, playbackDispatcher, playbackResponses, completion } = await beginPlayback();
    await completion;
    sinon.assert.calledOnce(webSocketService.sendMessage);
    expect(webSocketService.sendMessage.firstCall.args).to.deep.equal(["conn-1", {
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: "call-weather-playback",
        output: JSON.stringify({ temperature: 72, conditions: "Sunny" }),
      },
    }]);

    const waitingEvent = playbackResponses.find(response => response.data?.type === "realtime.response.continuation.waiting_for_playback");

    expect(waitingEvent?.data).to.deep.include({
      responseId: "resp-playback-gated-tool",
      reason: "tool_outputs_ready",
      playbackCancellation: true,
    });
    expect(waitingEvent?.data.continuationId).to.be.a("string");
    const continuationId: string = waitingEvent.data.continuationId;
    return { playbackRegistry, playbackDispatcher, continuationId };
  }

  it("claims a terminal event once even while its tool is still running", async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    toolExecutor.execute.callsFake(async () => {
      await blocked;
      return { temperature: 72 };
    });

    const { playbackDispatcher, playbackResponses, completion } = await beginPlayback();
    const done = playbackResponses.find(event => event.data?.type === "response.done").data;
    const replay = () => playbackDispatcher.dispatch({ ...done, event_id: "replay" }, "conn-1");
    const duplicate = replay();
    release();
    await Promise.all([completion, duplicate]);
    await replay();

    sinon.assert.calledOnce(toolExecutor.execute);
    sinon.assert.calledOnce(webSocketService.sendMessage);
    expect(playbackResponses.filter(event => event.data?.type === "response.done")).to.have.length(1);
  });

  it("can wait for client playback before continuing after realtime tool outputs", async () => {
    const { playbackRegistry, continuationId } = await pendingPlayback();
    await playbackRegistry.continueAfterClientPlayback("other-connection", continuationId, true);
    sinon.assert.calledOnce(webSocketService.sendMessage);
    await playbackRegistry.continueAfterClientPlayback("conn-1", continuationId);

    sinon.assert.calledTwice(webSocketService.sendMessage);
    expect(webSocketService.sendMessage.secondCall.args).to.deep.equal(["conn-1", {
      type: "response.create",
    }]);

    await playbackRegistry.continueAfterClientPlayback("conn-1", continuationId);

    sinon.assert.calledTwice(webSocketService.sendMessage);
  });

  for (const mode of ['immediate', 'after_client_playback'] as const) {
    it("settles an in-flight tool without re-opening playback when the caller interrupts in " + mode + " mode", async () => {
      let release!: () => void;
      let started!: () => void;
      const running = new Promise<void>(resolve => { started = resolve; });
      const blocked = new Promise<void>(resolve => { release = resolve; });
      toolExecutor.execute.callsFake(async () => {
        started();
        await blocked;
        return { temperature: 72, conditions: "Sunny" };
      });
      const { playbackDispatcher, playbackResponses, completion } = await beginPlayback(mode);
      await running;
      await playbackDispatcher.dispatch({
        type: "input_audio_buffer.speech_started",
        event_id: "mid-tool-interrupt",
        item_id: "next-user-turn",
        audio_start_ms: 80,
      }, "conn-1");
      release();
      await completion;

      sinon.assert.calledOnce(toolExecutor.execute);
      sinon.assert.calledOnce(webSocketService.sendMessage);
      expect(webSocketService.sendMessage.firstCall.args[1]).to.include({ type: "conversation.item.create" });
      expect(playbackResponses.map(event => event.data?.type)).not.to.include("realtime.response.continuation.waiting_for_playback");
    });
  }

  for (const interruption of ["client cancellation", "caller speech", "disconnect", "expiry"]) {
    it("cannot restart a previous turn after " + interruption, async () => {
      const { playbackRegistry, playbackDispatcher, continuationId } = await pendingPlayback();
      switch (interruption) {
        case "client cancellation":
          await playbackRegistry.continueAfterClientPlayback("conn-1", continuationId, true);
          break;
        case "caller speech":
          await playbackDispatcher.dispatch({
            type: "input_audio_buffer.speech_started",
            event_id: "speech-interrupt",
            item_id: "next-user-turn",
            audio_start_ms: 120,
          }, "conn-1");
          break;
        case "disconnect":
          playbackRegistry.clearConnection("conn-1");
          break;
        case "expiry":
          sandbox.stub(Date, "now").returns(new Date().getTime() + 36_000);
          break;
      }

      await playbackRegistry.continueAfterClientPlayback("conn-1", continuationId);
      await playbackRegistry.continueAfterClientPlayback("conn-1", continuationId);
      sinon.assert.calledOnce(webSocketService.sendMessage);
      sinon.assert.calledOnce(toolExecutor.execute);
    });
  }

  it("can directly submit approved tool outputs for UI approval decisions", async () => {
    const directDispatcher = new EventDispatcher<OpenAIRealtimeEventHandlerMap, ServerEvent>(
      loggerService,
      event => event.type
    );
    const directResponses: any[] = [];
    const directRegistry = new OpenAIRealtimeEventHandlerRegistry(
      directDispatcher,
      loggerService,
      "xai",
      payload => directResponses.push(payload),
      payload => errors.push(payload),
      webSocketService,
      toolExecutor,
      toolRegistry,
      messageAppService,
      connectionContextService,
      contentMediaService,
      conversationResponseNotificationService,
      realtimeWorkingContextRegistry,
      {
        toolContinuationMode: "after_client_playback",
        approvalDecisionMode: "direct_tool_output",
      }
    );

    await directRegistry.register();
    directRegistry.configureToolSelection('conn-1', weatherTools);

    toolRegistry.getApprovalPolicyForFunction.withArgs("get_current_weather").returns({
      mode: "always",
      summary: "Approve weather lookup",
    } as any);

    await directDispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-direct-user",
      previous_item_id: null,
      item: {
        id: "item-direct-user",
        type: "message",
        status: "completed",
        role: "user",
        content: [{ type: "input_text", text: "Check the weather with approval." }],
      },
    } as any, "conn-1");

    await directDispatcher.dispatch({
      type: "response.done",
      event_id: "event-direct-approval-required",
      response: {
        object: "realtime.response",
        id: "resp-direct-approval-required",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-direct-gated-tool-call",
            type: "function_call",
            status: "completed",
            name: "get_current_weather",
            call_id: "call-weather-direct-gated",
            arguments: "{\"location\":\"Las Vegas, NV\",\"unit\":\"fahrenheit\"}",
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    const approvalRequiredEvent = directResponses.find(response => response.data?.contentItem?.status === "requires_approval");
    const approvalRequestId = approvalRequiredEvent?.data.contentItem.pendingApproval.approvalRequestId;

    expect(approvalRequestId).to.be.a("string");
    const approvalturnId = approvalRequiredEvent?.data.turnId;

    expect(approvalturnId).to.be.a("string");

    await directDispatcher.dispatch({
      type: "response.done",
      event_id: "event-direct-approval-prompt",
      response: {
        object: "realtime.response",
        id: "resp-direct-approval-prompt",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-direct-approval-prompt",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: "Please approve this request." }],
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    webSocketService.sendMessage.resetHistory();
    toolExecutor.execute.resetHistory();
    directResponses.length = 0;

    await directRegistry.submitToolApprovalDecision("conn-1", {
      approvalRequestId,
      decision: "approve",
      userId: "user-1",
      conversationId: "conv-1",
      source: "ui",
    });

    sinon.assert.calledOnceWithExactly(toolExecutor.execute, {
      toolName: "get_current_weather",
      toolArguments: "{\"location\":\"Las Vegas, NV\",\"unit\":\"fahrenheit\"}",
      providerToolCallId: "call-weather-direct-gated",
      context: { userId: "user-1", selectedFunctionNames: weatherTools, conversation: { id: "conv-1" } },
    });
    sinon.assert.calledOnce(webSocketService.sendMessage);
    expect(webSocketService.sendMessage.firstCall.args[1]).to.deep.equal({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: "call-weather-direct-gated",
        output: JSON.stringify({ temperature: 72, conditions: "Sunny" }),
      },
    });
    expect(JSON.stringify(webSocketService.sendMessage.firstCall.args[1])).to.not.contain("submit_tool_approval_decision");

    const emittedStatuses = directResponses
      .map(response => response.data?.contentItem?.status)
      .filter(Boolean);

    expect(emittedStatuses).to.include.members(["approved", "executing", "completed"]);
    const waitingEvent = directResponses.find(response => response.data?.type === "realtime.response.continuation.waiting_for_playback");

    expect(waitingEvent?.data).to.deep.include({
      responseId: "resp-direct-approval-required",
      reason: "tool_outputs_ready",
    });

    await directDispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-direct-tool-output-echo",
      previous_item_id: null,
      item: {
        id: "item-direct-tool-output-echo",
        object: "realtime.item",
        type: "function_call_output",
        status: "completed",
        role: "tool",
        call_id: "call-weather-direct-gated",
        output: JSON.stringify({ temperature: 72, conditions: "Sunny" }),
      },
    } as any, "conn-1");

    const directToolOutputEcho = directResponses.find(response => (
      response.data?.type === "conversation.entry.created"
      && response.data.firstTimelineItemId === "rt:item:item-direct-tool-output-echo"
    ));

    expect(directToolOutputEcho).to.be.undefined;

    await directDispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-direct-final-item",
      previous_item_id: "item-direct-tool-output-echo",
      item: {
        id: "item-direct-final-result",
        object: "realtime.item",
        type: "message",
        status: "in_progress",
        role: "assistant",
        content: [],
      },
    } as any, "conn-1");

    await directDispatcher.dispatch({
      type: "response.output_audio_transcript.delta",
      event_id: "event-direct-final-delta",
      response_id: "resp-direct-final-result",
      item_id: "item-direct-final-result",
      output_index: 0,
      content_index: 0,
      delta: "The approved weather lookup is complete.",
    } as any, "conn-1");

    const directFinalDelta = directResponses.find(response => (
      response.data?.type === "conversation.entry.delta"
      && response.data.timelineItemId === "rt:item:item-direct-final-result"
    ));

    expect(directFinalDelta?.data).to.deep.include({
      previousItemId: "rt:item:item-direct-tool-output-echo",
      turnId: approvalturnId,
    });

    await directDispatcher.dispatch({
      type: "response.done",
      event_id: "event-direct-final-done",
      response: {
        object: "realtime.response",
        id: "resp-direct-final-result",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-direct-final-result",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: "The approved weather lookup is complete." }],
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    const directFinalCompleted = directResponses.find(response => (
      response.data?.type === "conversation.entry.completed"
      && response.data.timelineItemId === "rt:item:item-direct-final-result"
    ));

    expect(directFinalCompleted?.data).to.deep.include({
      turnId: approvalturnId,
    });

    webSocketService.sendMessage.resetHistory();
    toolExecutor.execute.resetHistory();
    directResponses.length = 0;

    await directRegistry.submitToolApprovalDecision("conn-1", {
      approvalRequestId,
      decision: "approve",
      userId: "user-1",
      conversationId: "conv-1",
      source: "ui",
    });

    sinon.assert.notCalled(toolExecutor.execute);
    sinon.assert.notCalled(webSocketService.sendMessage);
    expect(directResponses).to.have.length(0);
  });

  it("creates realtime approval checkpoints and executes stored arguments after model-mediated approval", async () => {
    let savedMessageCount = 0;
    messageAppService.saveMessage.callsFake(async (message) => ({
      ...message,
      id: `saved-message-${++savedMessageCount}`,
      content: message.content,
    } as any));
    toolRegistry.getApprovalPolicyForFunction.withArgs("get_current_weather").returns({
      mode: "always",
      summary: "Approve weather lookup",
      approvalCategory: "external_read",
    } as any);

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-approval-required",
      response: {
        object: "realtime.response",
        id: "resp-approval-required",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-gated-tool-call",
            type: "function_call",
            status: "completed",
            name: "get_current_weather",
            call_id: "call-weather-gated",
            arguments: "{\"location\":\"Las Vegas, NV\",\"unit\":\"fahrenheit\"}",
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    const approvalRequiredEvent = responses.find(response => response.data?.contentItem?.status === "requires_approval");
    const pendingApproval = approvalRequiredEvent?.data.contentItem.pendingApproval;

    expect(pendingApproval).to.deep.include({
      summary: "Approve weather lookup",
      status: "pending",
    });
    expect(pendingApproval.gatedToolCalls[0]).to.deep.include({
      providerCallId: "call-weather-gated",
      toolName: "get_current_weather",
      summary: "Approve weather lookup",
      approvalCategory: "external_read",
    });
    expect(webSocketService.sendMessage.firstCall.args[1].item.output).to.contain('"status":"approval_required"');
    sinon.assert.notCalled(toolExecutor.execute);

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-approval-prompt",
      response: {
        object: "realtime.response",
        id: "resp-approval-prompt",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-approval-prompt",
            type: "message",
            status: "completed",
            role: "assistant",
            phase: "commentary",
            content: [{ type: "output_text", text: "Please approve the weather lookup." }],
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    const approvalPromptSave = messageAppService.saveMessage.firstCall.args[0];

    expect(approvalPromptSave.content.some((item: any) => item.type === "tool_invocation" && item.status === "requires_approval")).to.equal(true);

    responses.length = 0;
    toolExecutor.execute.resetHistory();
    webSocketService.sendMessage.resetHistory();

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-approval-decision",
      response: {
        object: "realtime.response",
        id: "resp-approval-decision",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-approval-decision-tool-call",
            type: "function_call",
            status: "completed",
            name: "submit_tool_approval_decision",
            call_id: "call-approval-decision",
            arguments: JSON.stringify({
              approvalRequestId: pendingApproval.approvalRequestId,
              decision: "approved",
            }),
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    const emittedStatuses = responses
      .map(response => response.data?.contentItem?.status)
      .filter(Boolean);

    expect(emittedStatuses).to.include.members(["approved", "executing", "completed"]);
    sinon.assert.calledOnceWithExactly(toolExecutor.execute, {
      toolName: "get_current_weather",
      toolArguments: "{\"location\":\"Las Vegas, NV\",\"unit\":\"fahrenheit\"}",
      providerToolCallId: "call-weather-gated",
      context: { userId: "user-1", selectedFunctionNames: weatherTools, conversation: { id: "conv-1" } },
    });
    expect(webSocketService.sendMessage.firstCall.args[1]).to.deep.include({
      type: "conversation.item.create",
    });
    expect(webSocketService.sendMessage.firstCall.args[1].item).to.deep.include({
      type: "function_call_output",
      call_id: "call-approval-decision",
    });
    expect(webSocketService.sendMessage.firstCall.args[1].item.output).to.contain('"status":"completed"');
    sinon.assert.calledWith(
      messageAppService.updateMessageContent,
      "saved-message-1",
      sinon.match((content: any[]) => content.some(item => item.type === "tool_invocation" && item.status === "completed"))
    );

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-approval-final-answer",
      response: {
        object: "realtime.response",
        id: "resp-approval-final-answer",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-approval-final-answer",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: "The weather lookup is complete." }],
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    const finalAnswerSave = messageAppService.saveMessage.secondCall.args[0];

    expect(finalAnswerSave.content.some((item: any) => item.type === "tool_invocation")).to.equal(false);
    const finalTextItem = finalAnswerSave.content.find((item): item is any => item.type === "text");

    expect(finalTextItem).to.not.be.undefined;
    expect(finalTextItem).to.deep.include({
      type: "text",
      text: "The weather lookup is complete.",
    });
    expect(finalTextItem?.contentItemId).to.be.a("string");
    const finalPersistedEvent = responses.find(response => response.data?.type === "conversation.message.persisted");

    expect(finalPersistedEvent?.data).to.deep.include({
      role: "assistant",
      sessionId: finalAnswerSave.realtime?.source?.sessionId,
      timelineItemId: finalAnswerSave.realtime?.source?.timelineItemId,
      contentItemId: finalAnswerSave.realtime?.source?.contentItemId,
      turnId: finalAnswerSave.realtime?.source?.turnId,
    });

    responses.length = 0;
    toolExecutor.execute.resetHistory();
    webSocketService.sendMessage.resetHistory();

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-approval-decision-duplicate",
      response: {
        object: "realtime.response",
        id: "resp-approval-decision-duplicate",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-approval-decision-tool-call-duplicate",
            type: "function_call",
            status: "completed",
            name: "submit_tool_approval_decision",
            call_id: "call-approval-decision-duplicate",
            arguments: JSON.stringify({
              approvalRequestId: pendingApproval.approvalRequestId,
              decision: "approved",
            }),
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    const duplicateDecisionStatuses = responses
      .filter(response => response.data?.contentItem?.functionName === "submit_tool_approval_decision")
      .map(response => response.data?.contentItem?.status)
      .filter(Boolean);

    expect(duplicateDecisionStatuses).to.not.include("failed");
    sinon.assert.notCalled(toolExecutor.execute);
    sinon.assert.calledOnce(webSocketService.sendMessage);
    expect(webSocketService.sendMessage.firstCall.args[1].item).to.deep.include({
      type: "function_call_output",
      call_id: "call-approval-decision-duplicate",
    });
    expect(webSocketService.sendMessage.firstCall.args[1].item.output).to.contain('"status":"completed"');
  });

  it("routes manual realtime approval decisions through the provider decision tool flow", async () => {
    toolRegistry.getApprovalPolicyForFunction.withArgs("get_current_weather").returns({
      mode: "always",
      summary: "Approve weather lookup",
    } as any);

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-ui-approval-required",
      response: {
        object: "realtime.response",
        id: "resp-ui-approval-required",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-ui-gated-tool-call",
            type: "function_call",
            status: "completed",
            name: "get_current_weather",
            call_id: "call-weather-ui-gated",
            arguments: "{\"location\":\"Las Vegas, NV\",\"unit\":\"fahrenheit\"}",
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    const approvalRequiredEvent = responses.find(response => response.data?.contentItem?.status === "requires_approval");
    const approvalRequestId = approvalRequiredEvent?.data.contentItem.pendingApproval.approvalRequestId;

    expect(approvalRequestId).to.be.a("string");

    webSocketService.sendMessage.resetHistory();
    toolExecutor.execute.resetHistory();

    await registry.submitToolApprovalDecision("conn-1", {
      approvalRequestId,
      decision: "approve",
      userId: "user-1",
      conversationId: "conv-1",
      source: "ui",
    });

    sinon.assert.notCalled(toolExecutor.execute);
    sinon.assert.calledTwice(webSocketService.sendMessage);
    expect(webSocketService.sendMessage.firstCall.args[1]).to.deep.include({
      type: "conversation.item.create",
    });
    expect(webSocketService.sendMessage.firstCall.args[1].item).to.deep.include({
      type: "message",
      role: "user",
    });
    expect(webSocketService.sendMessage.firstCall.args[1].item.content[0].text).to.contain("Call submit_tool_approval_decision now");
    expect(webSocketService.sendMessage.firstCall.args[1].item.content[0].text).to.not.contain("Result:");
    expect(webSocketService.sendMessage.secondCall.args[1]).to.deep.equal({
      type: "response.create",
    });

    const approvalCueText = webSocketService.sendMessage.firstCall.args[1].item.content[0].text;

    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-ui-approval-cue-item-added",
      previous_item_id: "item-ui-gated-tool-call",
      item: {
        id: "item-ui-approval-cue-user",
        object: "realtime.item",
        type: "message",
        status: "completed",
        role: "user",
        content: [{ type: "input_text", text: approvalCueText }],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-ui-approval-cue-assistant-added",
      previous_item_id: "item-ui-approval-cue-user",
      item: {
        id: "item-ui-approval-decision-commentary",
        object: "realtime.item",
        type: "message",
        status: "in_progress",
        role: "assistant",
        content: [],
      },
    } as any, "conn-1");

    expect(responses.some(response => (
      response.data?.type === "conversation.entry.created"
      && response.data.firstTimelineItemId === "rt:item:item-ui-approval-cue-user"
    ))).to.equal(false);

    const canonicalApprovalCueAssistant = responses.find(response => (
      response.data?.type === "conversation.entry.created"
      && response.data.firstTimelineItemId === "rt:item:item-ui-approval-decision-commentary"
    ));

    expect(canonicalApprovalCueAssistant?.data).to.deep.include({
      entryRole: "assistant",
    });
    expect(canonicalApprovalCueAssistant?.data.previousEntryId).to.match(/^rt:entry:/);
    expect(canonicalApprovalCueAssistant?.data.firstTimelineItemId).to.equal("rt:item:item-ui-approval-decision-commentary");

    await dispatcher.dispatch({
      type: "response.created",
      event_id: "event-ui-approval-decision-created",
      response: {
        object: "realtime.response",
        id: "resp-ui-approval-decision-after-manual",
        status: "in_progress",
        status_details: null,
        output: [],
        usage: null,
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.output_item.added",
      event_id: "event-ui-approval-decision-commentary-item",
      response_id: "resp-ui-approval-decision-after-manual",
      output_index: 0,
      item: {
        id: "item-ui-approval-decision-commentary",
        type: "message",
        status: "in_progress",
        role: "assistant",
        content: [],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.output_audio_transcript.delta",
      event_id: "event-ui-approval-decision-commentary-delta",
      response_id: "resp-ui-approval-decision-after-manual",
      item_id: "item-ui-approval-decision-commentary",
      output_index: 0,
      content_index: 0,
      delta: "Okay, I'll submit that approval now.",
    } as any, "conn-1");

    const manualApprovalCueDelta = responses.find(response => (
      response.data?.type === "conversation.entry.delta"
      && response.data.providerResponseId === "resp-ui-approval-decision-after-manual"
    ));

    expect(manualApprovalCueDelta?.data).to.deep.include({
      contentType: "text",
      delta: "Okay, I'll submit that approval now.",
      previousItemId: "rt:item:item-ui-approval-cue-user",
    });
    expect(manualApprovalCueDelta?.data.turnId).to.be.a("string");
    expect(manualApprovalCueDelta?.data.contentItemId).to.match(/^rt:content:text:/);

    webSocketService.sendMessage.resetHistory();
    toolExecutor.execute.resetHistory();

    await registry.submitToolApprovalDecision("conn-1", {
      approvalRequestId,
      decision: "approve",
      userId: "user-1",
      conversationId: "conv-1",
      source: "ui",
    });

    sinon.assert.notCalled(toolExecutor.execute);
    sinon.assert.notCalled(webSocketService.sendMessage);

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-ui-approval-decision-after-manual",
      response: {
        object: "realtime.response",
        id: "resp-ui-approval-decision-after-manual",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-ui-approval-decision-after-manual",
            type: "function_call",
            status: "completed",
            name: "submit_tool_approval_decision",
            call_id: "call-ui-approval-decision-after-manual",
            arguments: JSON.stringify({
              approvalRequestId,
              decision: "approved",
            }),
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    sinon.assert.calledOnceWithExactly(toolExecutor.execute, {
      toolName: "get_current_weather",
      toolArguments: "{\"location\":\"Las Vegas, NV\",\"unit\":\"fahrenheit\"}",
      providerToolCallId: "call-weather-ui-gated",
      context: { userId: "user-1", selectedFunctionNames: weatherTools, conversation: { id: "conv-1" } },
    });
    sinon.assert.calledTwice(webSocketService.sendMessage);
    expect(webSocketService.sendMessage.firstCall.args[1].item).to.deep.include({
      type: "function_call_output",
      call_id: "call-ui-approval-decision-after-manual",
    });
    expect(webSocketService.sendMessage.secondCall.args[1]).to.deep.equal({
      type: "response.create",
    });

    await dispatcher.dispatch({
      type: "response.created",
      event_id: "event-ui-final-created",
      response: {
        object: "realtime.response",
        id: "resp-ui-final-after-manual",
        status: "in_progress",
        status_details: null,
        output: [],
        usage: null,
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.output_item.added",
      event_id: "event-ui-final-item",
      response_id: "resp-ui-final-after-manual",
      output_index: 0,
      item: {
        id: "item-ui-final-after-manual",
        type: "message",
        status: "in_progress",
        role: "assistant",
        content: [],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.output_audio_transcript.delta",
      event_id: "event-ui-final-delta",
      response_id: "resp-ui-final-after-manual",
      item_id: "item-ui-final-after-manual",
      output_index: 0,
      content_index: 0,
      delta: "Done. The result is 3.",
    } as any, "conn-1");

    const finalAnswerDelta = responses.find(response => (
      response.data?.type === "conversation.entry.delta"
      && response.data.providerResponseId === "resp-ui-final-after-manual"
    ));

    expect(finalAnswerDelta?.data).to.deep.include({
      contentType: "text",
      delta: "Done. The result is 3.",
    });
    expect(finalAnswerDelta?.data.turnId).to.equal(manualApprovalCueDelta?.data.turnId);
    expect(finalAnswerDelta?.data.turnId).to.equal(manualApprovalCueDelta?.data.turnId);
    expect(finalAnswerDelta?.data.contentItemId).to.match(/^rt:content:text:/);
  });

  it("keeps realtime tool updates scoped to the current user interaction", async () => {
    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-user-1",
      previous_item_id: null,
      item: {
        id: "item-user-1",
        type: "message",
        status: "completed",
        role: "user",
        content: [{ type: "input_text", text: "weather once" }],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-response-1",
      response: {
        object: "realtime.response",
        id: "resp-1",
        status: "completed",
        status_details: null,
        output: [{
          id: "item-tool-call-1",
          type: "function_call",
          status: "completed",
          name: "get_current_weather",
          call_id: "call-weather-1",
          arguments: "{\"location\":\"Monroe, MI\",\"unit\":\"fahrenheit\"}",
        }],
        usage: null,
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-user-2",
      previous_item_id: "item-tool-call-1",
      item: {
        id: "item-user-2",
        type: "message",
        status: "completed",
        role: "user",
        content: [{ type: "input_text", text: "weather twice" }],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-response-2",
      response: {
        object: "realtime.response",
        id: "resp-2",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-tool-call-2a",
            type: "function_call",
            status: "completed",
            name: "get_current_weather",
            call_id: "call-weather-2a",
            arguments: "{\"location\":\"Monroe, MI\",\"unit\":\"fahrenheit\"}",
          },
          {
            id: "item-tool-call-2b",
            type: "function_call",
            status: "completed",
            name: "get_current_weather",
            call_id: "call-weather-2b",
            arguments: "{\"location\":\"Monroe, MI\",\"unit\":\"fahrenheit\"}",
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    const completedToolEvents = responses.filter(response => (
      response.data?.type === "conversation.entry.content_item.updated"
      && response.data.contentItem?.type === "tool_invocation"
      && response.data.contentItem?.status === "completed"
    ));

    expect(completedToolEvents.map(response => response.data.timelineItemId)).to.deep.equal([
      "rt:item:item-tool-call-1",
      "rt:item:item-tool-call-2a",
      "rt:item:item-tool-call-2b",
    ]);
    expect(completedToolEvents[0].data.entryId).to.match(/^rt:entry:[0-9a-f]{32}$/);
    expect(completedToolEvents[1].data.entryId).to.match(/^rt:entry:[0-9a-f]{32}$/);
    expect(completedToolEvents[2].data.entryId).to.equal(completedToolEvents[1].data.entryId);
    expect(completedToolEvents[0].data.turnId).to.not.equal(completedToolEvents[1].data.turnId);
    expect(completedToolEvents[2].data.turnId).to.equal(completedToolEvents[1].data.turnId);
    expect(new Set(completedToolEvents.map(response => response.data.contentItem.contentItemId)).size).to.equal(3);
  });

  it("keeps assistant deltas scoped to the interaction active when the output item was added", async () => {
    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-user-1",
      previous_item_id: null,
      item: {
        id: "item-user-1",
        type: "message",
        status: "completed",
        role: "user",
        content: [{ type: "input_text", text: "hello" }],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.output_item.added",
      event_id: "event-output-1",
      response_id: "resp-1",
      output_index: 0,
      item: {
        id: "item-assistant-1",
        type: "message",
        status: "in_progress",
        role: "assistant",
        content: [],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-user-2",
      previous_item_id: "item-user-1",
      item: {
        id: "item-user-2",
        type: "message",
        status: "completed",
        role: "user",
        content: [{ type: "input_text", text: "tell me a joke" }],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.output_audio_transcript.delta",
      event_id: "event-delta-1",
      response_id: "resp-1",
      item_id: "item-assistant-1",
      output_index: 0,
      content_index: 0,
      delta: "I'm doing great.",
    } as any, "conn-1");

    const canonicalAssistantItem = responses.find(response => (
      response.data?.type === "conversation.entry.created"
      && response.data.firstTimelineItemId === "rt:item:item-assistant-1"
    ));
    const canonicalAssistantDelta = responses.find(response => (
      response.data?.type === "conversation.entry.delta"
      && response.data.timelineItemId === "rt:item:item-assistant-1"
    ));

    expect(canonicalAssistantItem?.data).to.deep.include({
      entryRole: "assistant",
    });
    expect(canonicalAssistantItem?.data.entryId).to.match(/^rt:entry:/);
    expect(canonicalAssistantDelta?.data).to.deep.include({
      timelineItemId: "rt:item:item-assistant-1",
      delta: "I'm doing great.",
      providerResponseId: "resp-1",
      providerOutputIndex: 0,
    });
  });

  it("returns failed realtime tool calls to the model without closing the connection", async () => {
    toolExecutor.execute.rejects(new Error("Failed to retrieve weather data: 404 - Not Found"));

    const responseDoneEvent = {
      type: "response.done",
      event_id: "event-tool-failed",
      response: {
        object: "realtime.response",
        id: "resp-tool-failed",
        status: "completed",
        status_details: null,
        output: [{
          id: "item-tool-call-failed",
          type: "function_call",
          status: "completed",
          name: "get_current_weather",
          call_id: "call-weather-failed",
          arguments: "{\"location\":\"Atlantis\",\"unit\":\"fahrenheit\"}",
        }],
        usage: null,
      },
    } as any;

    await dispatcher.dispatch(responseDoneEvent, "conn-1");

    const failedToolEvent = responses.find(response => (
      response.data?.type === "conversation.entry.content_item.updated"
      && response.data.contentItem?.type === "tool_invocation"
      && response.data.contentItem?.status === "failed"
    ));

    expect(failedToolEvent?.data).to.deep.include({
      type: "conversation.entry.content_item.updated",
      timelineItemId: "rt:item:item-tool-call-failed",
      entryRole: "assistant",
      status: "failed",
    });
    expect(failedToolEvent?.data.contentItem).to.deep.include({
      type: "tool_invocation",
      toolId: "weather",
      functionName: "get_current_weather",
      status: "failed",
    });
    expect(failedToolEvent?.data.contentItem.displayResult.value).to.deep.equal({
      ok: false,
      error: {
        toolName: "get_current_weather",
        message: "Failed to retrieve weather data: 404 - Not Found",
      },
    });
    sinon.assert.notCalled(messageAppService.saveMessage);
    sinon.assert.notCalled(conversationResponseNotificationService.notifyCompletedResponse);
    sinon.assert.calledOnceWithExactly(toolExecutor.execute, {
      toolName: "get_current_weather",
      toolArguments: "{\"location\":\"Atlantis\",\"unit\":\"fahrenheit\"}",
      providerToolCallId: "call-weather-failed",
      context: { userId: "user-1", selectedFunctionNames: weatherTools, conversation: { id: "conv-1" } },
    });
    sinon.assert.calledTwice(webSocketService.sendMessage);
    const toolOutput = JSON.parse(webSocketService.sendMessage.firstCall.args[1].item.output);

    expect(webSocketService.sendMessage.firstCall.args[0]).to.equal("conn-1");
    expect(webSocketService.sendMessage.firstCall.args[1]).to.deep.include({
      type: "conversation.item.create",
    });
    expect(webSocketService.sendMessage.firstCall.args[1].item).to.deep.include({
      type: "function_call_output",
      call_id: "call-weather-failed",
    });
    expect(toolOutput).to.deep.equal({
      ok: false,
      error: {
        toolName: "get_current_weather",
        message: "Failed to retrieve weather data: 404 - Not Found",
      },
    });
    expect(webSocketService.sendMessage.secondCall.args).to.deep.equal(["conn-1", {
      type: "response.create",
    }]);
    expect(errors).to.deep.equal([]);
  });

  it("emits normalized final text deltas only for non-commentary output", async () => {
    await dispatcher.dispatch({
      type: "response.output_item.added",
      event_id: "event-output-1",
      response_id: "resp-1",
      output_index: 0,
      item: {
        id: "item-answer",
        type: "message",
        status: "in_progress",
        role: "assistant",
        content: [],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.output_audio_transcript.delta",
      event_id: "event-delta-1",
      response_id: "resp-1",
      item_id: "item-answer",
      output_index: 0,
      content_index: 0,
      delta: "The corridor breathed.",
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.output_item.added",
      event_id: "event-output-2",
      response_id: "resp-1",
      output_index: 1,
      item: {
        id: "item-commentary",
        type: "message",
        status: "in_progress",
        role: "assistant",
        phase: "commentary",
        content: [],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.output_audio_transcript.delta",
      event_id: "event-delta-2",
      response_id: "resp-1",
      item_id: "item-commentary",
      output_index: 1,
      content_index: 0,
      delta: "Let me set the scene.",
    } as any, "conn-1");

    const canonicalTextDelta = responses.find(response => response.data.type === "conversation.entry.delta" && response.data.contentType === "text");
    const canonicalIntermediateDelta = responses.find(response => response.data.type === "conversation.entry.delta" && response.data.contentType === "intermediate_text");

    expect(canonicalTextDelta?.data).to.deep.include({
      type: "conversation.entry.delta",
      role: "assistant",
      contentType: "text",
      delta: "The corridor breathed.",
      entryRole: "assistant",
      receivedSequence: 1,
    });
    expect(canonicalTextDelta?.data.contentItemId).to.match(/^rt:content:text:/);
    expect(canonicalTextDelta?.data.sessionId).to.match(/^rt:session:/);
    expect(canonicalTextDelta?.data.realtimeSessionId).to.be.undefined;
    expect(canonicalTextDelta?.data.timelineItemId).to.equal("rt:item:item-answer");
    expect(canonicalIntermediateDelta?.data).to.deep.include({
      type: "conversation.entry.delta",
      role: "assistant",
      contentType: "intermediate_text",
      delta: "Let me set the scene.",
      entryRole: "assistant",
      receivedSequence: 3,
    });
    expect(canonicalIntermediateDelta?.data.timelineItemId).to.equal("rt:item:item-commentary");
    expect(responses.some(response => response.data.type === "message.text.delta")).to.equal(false);
    expect(responses.some(response => response.data.type === "message.intermediate.delta")).to.equal(false);
    sinon.assert.notCalled(messageAppService.saveMessage);
  });

  it("drops interrupted frames and captions while allowing the next response", async () => {
    const send = (responseId: string, transcript = false) => dispatcher.dispatch({
      type: transcript ? "response.output_audio_transcript.delta" : "response.output_audio.delta",
      event_id: "output-" + responseId,
      response_id: responseId,
      item_id: "item-" + responseId,
      output_index: 0,
      content_index: 0,
      delta: transcript ? "late caption" : "AAAA",
    } as any, "conn-1");

    await send("old");
    await dispatcher.dispatch({
      type: "input_audio_buffer.speech_started",
      event_id: "interruption",
      audio_start_ms: 10,
      item_id: "caller",
    }, "conn-1");
    await send("old");
    await send("old", true);
    await dispatcher.dispatch({
      type: "response.done",
      event_id: "cancelled",
      response: { id: "old", status: "cancelled", output: [] },
    } as any, "conn-1");
    await send("new");
    await send("old");
    await send("old", true);
    const frames = responses.filter(event => event.data?.type === "response.output_audio.delta");
    expect(frames.map(event => event.data.response_id)).to.deep.equal(["old", "new"]);
    expect(responses.some(event => event.data?.delta === "late caption")).to.equal(false);
    sinon.assert.calledTwice(audioArchive.append);
  });

  it("emits realtime audio deltas before queuing archival", async () => {
    audioArchive.append.callsFake(() => {
      expect(responses.some(response => response.data?.type === "response.output_audio.delta")).to.equal(true);
    });

    await dispatcher.dispatch({
      type: "response.output_audio.delta",
      event_id: "event-audio-delta",
      response_id: "resp-audio",
      item_id: "item-audio",
      output_index: 0,
      content_index: 0,
      delta: Buffer.from("audio-frame").toString("base64"),
    } as any, "conn-1");

    const audioDeltaEvent = responses.find(response => response.data?.type === "response.output_audio.delta");

    expect(audioDeltaEvent?.data).to.deep.include({
      type: "response.output_audio.delta",
      response_id: "resp-audio",
    });
    sinon.assert.calledOnceWithExactly(
      audioArchive.append,
      "conn-1",
      "resp-audio",
      Buffer.from("audio-frame"),
    );
  });

  it("skips unavailable realtime audio archives on response.output_audio.done rather than crashing", async () => {
    audioArchive.finalize.resolves({
      status: "unavailable",
      reason: "target_missing",
    });

    await dispatcher.dispatch({
      type: "response.output_audio.done",
      event_id: "event-audio-done",
      response_id: "resp-audio",
      output_index: 0,
      content_index: 0,
    } as any, "conn-1");

    const audioDoneEvent = responses.find(response => response.data?.type === "response.output_audio.done");

    expect(audioDoneEvent?.data).to.deep.include({
      type: "response.output_audio.done",
      response_id: "resp-audio",
    });
    sinon.assert.calledOnce(audioArchive.finalize);
  });

  it("adds user timeline metadata to completed input audio transcription before saving", async () => {
    messageAppService.saveMessage.callsFake(async (message: any) => {
      const transcriptEvent = responses.find(response => response.data?.type === "conversation.item.input_audio_transcription.completed");

      expect(transcriptEvent?.data).to.deep.include({
        type: "conversation.item.input_audio_transcription.completed",
        role: "user",
        receivedSequence: 0,
      });
      expect(message).to.deep.include({
        role: "user",
      });
      expect(message.realtime?.source).to.deep.equal({
        sessionId: transcriptEvent?.data.sessionId,
        entryId: transcriptEvent?.data.entryId,
        timelineItemId: transcriptEvent?.data.timelineItemId,
        contentItemId: transcriptEvent?.data.contentItemId,
        turnId: transcriptEvent?.data.turnId,
      });
      expect(message.content[0]).to.deep.include({
        type: "text",
        contentItemId: transcriptEvent?.data.contentItemId,
        text: "hello",
      });

      return { id: "msg-user", ...message } as any;
    });

    await dispatcher.dispatch({
      type: "input_audio_buffer.speech_started",
      event_id: "event-speech-started",
      audio_start_ms: 0,
      item_id: "item-user",
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "conversation.item.input_audio_transcription.completed",
      event_id: "event-transcript-completed",
      item_id: "item-user",
      content_index: 0,
      transcript: "hello",
    } as any, "conn-1");

    const transcriptEvent = responses.find(response => response.data?.type === "conversation.item.input_audio_transcription.completed");
    const transcriptUpdateEvent = responses.find(response => response.data?.type === "conversation.entry.content_item.updated");

    expect(transcriptEvent?.data.sessionId).to.match(/^rt:session:/);
    expect(transcriptEvent?.data.realtimeSessionId).to.be.undefined;
    expect(transcriptEvent?.data.timelineItemId).to.equal("rt:item:item-user");
    expect(transcriptEvent?.data.contentItemId).to.match(/^rt:content:/);
    expect(transcriptUpdateEvent?.data).to.deep.include({
      type: "conversation.entry.content_item.updated",
      role: "user",
      status: "completed",
    });
    expect(transcriptUpdateEvent?.data.contentItem).to.deep.include({
      type: "text",
      text: "hello",
    });
    expect(transcriptUpdateEvent?.data.timelineItemId).to.equal(transcriptEvent?.data.timelineItemId);
    expect(transcriptUpdateEvent?.data.contentItemId).to.equal(transcriptEvent?.data.contentItemId);
    const canonicalMessageCompletedEvent = responses.find(response => response.data?.type === "conversation.entry.completed");

    expect(canonicalMessageCompletedEvent?.data).to.deep.include({
      type: "conversation.entry.completed",
      role: "user",
    });
    expect(canonicalMessageCompletedEvent?.data.timelineItemId).to.equal(transcriptEvent?.data.timelineItemId);
    expect(canonicalMessageCompletedEvent?.data.message.realtime?.source).to.deep.include({
      sessionId: transcriptEvent?.data.sessionId,
      timelineItemId: transcriptEvent?.data.timelineItemId,
    });
    sinon.assert.calledOnce(messageAppService.saveMessage);
  });

  it("saves duplicate completed user transcripts once for the same realtime item", async () => {
    let releaseSave: (() => void) | undefined;
    const saveGate = new Promise<void>(resolve => {
      releaseSave = resolve;
    });
    messageAppService.saveMessage.callsFake(async (message: any) => {
      await saveGate;

      return { id: "msg-user-deduped", ...message } as any;
    });

    await dispatcher.dispatch({
      type: "input_audio_buffer.speech_started",
      event_id: "event-deduped-speech-started",
      audio_start_ms: 0,
      item_id: "item-user-deduped",
    } as any, "conn-1");

    const firstCompleted = dispatcher.dispatch({
      type: "conversation.item.input_audio_transcription.completed",
      event_id: "event-transcript-completed-1",
      item_id: "item-user-deduped",
      content_index: 0,
      transcript: "thank you so much",
    } as any, "conn-1");
    const secondCompleted = dispatcher.dispatch({
      type: "conversation.item.input_audio_transcription.completed",
      event_id: "event-transcript-completed-2",
      item_id: "item-user-deduped",
      content_index: 0,
      transcript: "thank you so much",
    } as any, "conn-1");

    await Promise.resolve();

    sinon.assert.calledOnce(messageAppService.saveMessage);
    releaseSave?.();

    await Promise.all([firstCompleted, secondCompleted]);

    const completedUserMessages = responses.filter(response => (
      response.data?.type === "conversation.entry.completed"
      && response.data.role === "user"
    ));

    sinon.assert.calledOnce(messageAppService.saveMessage);
    expect(completedUserMessages).to.have.length(1);
    expect(completedUserMessages[0].data.message.id).to.equal("msg-user-deduped");
  });

  it("emits timeline metadata for empty input audio transcripts without saving a user message", async () => {
    await dispatcher.dispatch({
      type: "input_audio_buffer.speech_started",
      event_id: "event-empty-speech-started",
      audio_start_ms: 0,
      item_id: "item-empty-user",
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "conversation.item.input_audio_transcription.completed",
      event_id: "event-empty-transcript-completed",
      item_id: "item-empty-user",
      content_index: 0,
      transcript: "",
    } as any, "conn-1");

    const transcriptEvent = responses.find(response => response.data?.type === "conversation.item.input_audio_transcription.completed");

    expect(transcriptEvent?.data).to.deep.include({
      type: "conversation.item.input_audio_transcription.completed",
      role: "user",
      timelineItemId: "rt:item:item-empty-user",
      receivedSequence: 0,
    });
    expect(transcriptEvent?.data.contentItemId).to.match(/^rt:content:/);
    expect(responses.some(response => response.data?.type === "conversation.entry.content_item.updated")).to.equal(false);
    expect(responses.some(response => response.data?.type === "conversation.entry.completed")).to.equal(false);
    sinon.assert.notCalled(messageAppService.saveMessage);
  });

  it("streams user transcription deltas immediately and finalizes the same content item", async () => {
    messageAppService.saveMessage.callsFake(async () => {
      const transcriptDeltaEvent = responses.find(response => response.data?.type === "conversation.entry.delta");
      const transcriptCompletedEvent = responses.find(response => response.data?.type === "conversation.entry.content_item.updated");

      expect(transcriptDeltaEvent).to.not.be.undefined;
      expect(transcriptCompletedEvent).to.not.be.undefined;

      return { id: "msg-user", role: "user", content: [{ type: "text", text: "what's the weather" }] } as any;
    });

    await dispatcher.dispatch({
      type: "input_audio_buffer.speech_started",
      event_id: "event-speech-started",
      audio_start_ms: 0,
      item_id: "item-user",
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "conversation.item.input_audio_transcription.delta",
      event_id: "event-transcript-delta",
      item_id: "item-user",
      content_index: 0,
      delta: "what's the",
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "conversation.item.input_audio_transcription.completed",
      event_id: "event-transcript-completed",
      item_id: "item-user",
      content_index: 0,
      transcript: "what's the weather",
    } as any, "conn-1");

    const rawTranscriptDeltaEvent = responses.find(response => response.data?.type === "conversation.item.input_audio_transcription.delta");
    const transcriptDeltaEvent = responses.find(response => response.data?.type === "conversation.entry.delta");
    const transcriptCompletedEvent = responses.find(response => response.data?.type === "conversation.entry.content_item.updated");
    const itemAddedEvent = responses.find(response => response.data?.type === "conversation.entry.created");

    expect(rawTranscriptDeltaEvent?.data).to.deep.include({
      type: "conversation.item.input_audio_transcription.delta",
      role: "user",
      delta: "what's the",
      receivedSequence: 0,
    });
    expect(itemAddedEvent?.data).to.deep.include({
      firstTimelineItemId: "rt:item:item-user",
      entryRole: "user",
    });
    expect(transcriptDeltaEvent?.data).to.deep.include({
      type: "conversation.entry.delta",
      role: "user",
      delta: "what's the",
      receivedSequence: 0,
    });
    expect(transcriptCompletedEvent?.data).to.deep.include({
      type: "conversation.entry.content_item.updated",
      role: "user",
      status: "completed",
      receivedSequence: 1,
    });
    expect(transcriptCompletedEvent?.data.contentItem).to.deep.include({
      type: "text",
      text: "what's the weather",
    });
    expect(transcriptCompletedEvent?.data.timelineItemId).to.equal(transcriptDeltaEvent?.data.timelineItemId);
    expect(transcriptCompletedEvent?.data.contentItemId).to.equal(transcriptDeltaEvent?.data.contentItemId);
    sinon.assert.calledOnce(messageAppService.saveMessage);
  });

  it("attaches an assistant response to the user interaction projected from conversation.entry.created", async () => {
    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-user-item-added",
      previous_item_id: null,
      item: {
        id: "item-user-2",
        object: "realtime.item",
        type: "message",
        status: "completed",
        role: "user",
        content: [],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-response-done",
      response: {
        object: "realtime.response",
        id: "resp-2",
        status: "completed",
        status_details: null,
        output: [{
          id: "item-assistant-2",
          object: "realtime.item",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "Nice! What are we getting up to today?" }],
        }],
        usage: null,
      },
    } as any, "conn-1");

    sinon.assert.calledOnce(messageAppService.saveMessage);
    const [saveInput] = messageAppService.saveMessage.firstCall.args;
    const canonicalUserItemAdded = responses.find(response => (
      response.data?.type === "conversation.entry.created"
      && response.data?.firstTimelineItemId === "rt:item:item-user-2"
      && typeof response.data?.sessionId === "string"
    ));

    expect(saveInput.realtime?.source).to.deep.include({
      sessionId: canonicalUserItemAdded?.data.sessionId,
      timelineItemId: "rt:item:item-assistant-2",
      turnId: canonicalUserItemAdded?.data.turnId,
    });
    expect(canonicalUserItemAdded?.data.turnId).to.match(/^rt:turn:[0-9a-f]{32}$/);
    expect(canonicalUserItemAdded?.data.entryId).to.match(/^rt:entry:[0-9a-f]{32}$/);
  });

  it("persists assistant transcript text when a provider completes with empty response output", async () => {
    messageAppService.saveMessage.callsFake(async (message: any) => ({
      ...message,
      id: message.id ?? "msg-empty-output",
    }));

    await dispatcher.dispatch({
      type: "response.output_item.added",
      event_id: "event-empty-output-item-added",
      response_id: "resp-empty-output",
      output_index: 0,
      item: {
        id: "item-empty-output",
        object: "realtime.item",
        type: "message",
        status: "in_progress",
        role: "assistant",
        content: [],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.output_audio_transcript.delta",
      event_id: "event-empty-output-delta-1",
      response_id: "resp-empty-output",
      item_id: "item-empty-output",
      output_index: 0,
      content_index: 0,
      delta: "Here's the current weather",
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.output_audio_transcript.done",
      event_id: "event-empty-output-done",
      response_id: "resp-empty-output",
      item_id: "item-empty-output",
      output_index: 0,
      content_index: 0,
      transcript: "Here's the current weather for four random places.",
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-empty-output-response-done",
      response: {
        object: "realtime.response",
        id: "resp-empty-output",
        status: "completed",
        status_details: null,
        output: [],
        usage: null,
      },
    } as any, "conn-1");

    sinon.assert.calledOnce(messageAppService.saveMessage);
    const [saveInput] = messageAppService.saveMessage.firstCall.args;

    expect(saveInput.content.some((item: any) => (
      item.type === "text"
      && item.text === "Here's the current weather for four random places."
    ))).to.equal(true);
    expect(saveInput.realtime?.source).to.deep.include({
      timelineItemId: "rt:item:item-empty-output",
    });
    expect(responses.some(response => (
      response.data?.type === "conversation.entry.completed"
      && response.data.message?.id === saveInput.id
    ))).to.equal(true);
  });

  it("saves tool continuation display content with the empty-output final response without leaking into the next turn", async () => {
    messageAppService.saveMessage.callsFake(async (message: any) => ({
      id: message.content.some((item: any) => item.type === "tool_invocation")
        ? "msg-tool-continuation"
        : "msg-later",
      ...message,
    }));
    toolExecutor.execute.callsFake(async (input: any) => ({
      location: JSON.parse(input.toolArguments).location,
      temperature: "71",
    }));

    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-tool-user-added",
      previous_item_id: null,
      item: {
        id: "item-tool-user",
        object: "realtime.item",
        type: "message",
        status: "completed",
        role: "user",
        content: [{ type: "input_text", text: "Four random places." }],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-tool-response-done",
      response: {
        object: "realtime.response",
        id: "resp-tools",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-tool-intro",
            object: "realtime.item",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: "I'll fetch the current weather for four random places around the world." }],
          },
          {
            id: "item-tool-call-1",
            object: "realtime.item",
            type: "function_call",
            status: "completed",
            role: "user",
            name: "get_current_weather",
            call_id: "call-weather-1",
            arguments: "{\"location\":\"New York, NY\"}",
            content: [],
          },
          {
            id: "item-tool-call-2",
            object: "realtime.item",
            type: "function_call",
            status: "completed",
            role: "user",
            name: "get_current_weather",
            call_id: "call-weather-2",
            arguments: "{\"location\":\"London, UK\"}",
            content: [],
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    sinon.assert.notCalled(messageAppService.saveMessage);

    await dispatcher.dispatch({
      type: "response.output_item.added",
      event_id: "event-tool-final-added",
      response_id: "resp-tool-final",
      output_index: 0,
      item: {
        id: "item-tool-final",
        object: "realtime.item",
        type: "message",
        status: "in_progress",
        role: "assistant",
        content: [],
      },
    } as any, "conn-1");
    await dispatcher.dispatch({
      type: "response.output_text.done",
      event_id: "event-tool-final-text-done",
      response_id: "resp-tool-final",
      item_id: "item-tool-final",
      output_index: 0,
      content_index: 0,
      text: "Here's the current weather for four random places I picked.",
    } as any, "conn-1");
    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-tool-final-response-done",
      response: {
        object: "realtime.response",
        id: "resp-tool-final",
        status: "completed",
        status_details: null,
        output: [],
        usage: null,
      },
    } as any, "conn-1");

    sinon.assert.calledOnce(messageAppService.saveMessage);
    const [toolContinuationSaveInput] = messageAppService.saveMessage.firstCall.args;

    expect(toolContinuationSaveInput.content.map((item: any) => item.type)).to.deep.equal([
      "text",
      "tool_invocation",
      "tool_invocation",
      "text",
    ]);
    expect((toolContinuationSaveInput.content[0] as any).text).to.equal("I'll fetch the current weather for four random places around the world.");
    expect((toolContinuationSaveInput.content[3] as any).text).to.equal("Here's the current weather for four random places I picked.");

    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-later-user-added",
      previous_item_id: "item-tool-user",
      item: {
        id: "item-later-user",
        object: "realtime.item",
        type: "message",
        status: "completed",
        role: "user",
        content: [{ type: "input_text", text: "No more weather." }],
      },
    } as any, "conn-1");
    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-later-response-done",
      response: {
        object: "realtime.response",
        id: "resp-later",
        status: "completed",
        status_details: null,
        output: [{
          id: "item-later-assistant",
          object: "realtime.item",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "Got it, no more weather updates." }],
        }],
        usage: null,
      },
    } as any, "conn-1");

    sinon.assert.calledTwice(messageAppService.saveMessage);
    const [laterSaveInput] = messageAppService.saveMessage.secondCall.args;

    expect(laterSaveInput.content).to.deep.equal([{
      type: "text",
      contentItemId: (laterSaveInput.content[0] as any).contentItemId,
      text: "Got it, no more weather updates.",
    }]);
  });

  it("does not emit canonical placeholders for provider echoes of replayed conversation history", async () => {
    registry.registerProviderHistoryReplayItems("conn-1", [
      { role: "user", text: "Earlier user message." },
      { role: "assistant", text: "Earlier assistant answer." },
    ]);

    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-history-user-added",
      previous_item_id: null,
      item: {
        id: "item-history-user",
        object: "realtime.item",
        type: "message",
        status: "completed",
        role: "user",
        content: [{ type: "input_text", text: "Earlier user message." }],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-history-assistant-added",
      previous_item_id: "item-history-user",
      item: {
        id: "item-history-assistant",
        object: "realtime.item",
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: "Earlier assistant answer." }],
      },
    } as any, "conn-1");

    expect(responses.some(response => (
      response.data?.type === "conversation.entry.created"
      && response.data.firstTimelineItemId === "rt:item:item-history-user"
    ))).to.equal(false);
    expect(responses.some(response => (
      response.data?.type === "conversation.entry.created"
      && response.data.firstTimelineItemId === "rt:item:item-history-assistant"
    ))).to.equal(false);

    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-live-user-added",
      previous_item_id: "item-history-assistant",
      item: {
        id: "item-live-user",
        object: "realtime.item",
        type: "message",
        status: "completed",
        role: "user",
        content: [{ type: "input_text", text: "New live user message." }],
      },
    } as any, "conn-1");

    const canonicalLiveUserItemAdded = responses.find(response => (
      response.data?.type === "conversation.entry.created"
      && response.data.firstTimelineItemId === "rt:item:item-live-user"
    ));

    expect(canonicalLiveUserItemAdded?.data).to.deep.include({
      firstTimelineItemId: "rt:item:item-live-user",
      entryRole: "user",
      previousEntryId: null,
    });
    expect(canonicalLiveUserItemAdded?.data.previousItemId ?? null).to.be.null;
  });

  it("persists streamed user transcript deltas before saving the assistant when completed transcription is missing", async () => {
    messageAppService.saveMessage.onFirstCall().callsFake(async (message: any) => ({
      id: "msg-user-fallback",
      ...message,
    }));
    messageAppService.saveMessage.onSecondCall().callsFake(async (message: any) => ({
      id: "msg-assistant-fallback",
      ...message,
    }));

    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-user-item-added",
      previous_item_id: null,
      item: {
        id: "item-user-fallback",
        object: "realtime.item",
        type: "message",
        status: "completed",
        role: "user",
        content: [{ type: "input_audio", transcript: null }],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "conversation.item.input_audio_transcription.delta",
      event_id: "event-transcript-delta-1",
      item_id: "item-user-fallback",
      content_index: 0,
      delta: "Captain of vibes",
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-response-done",
      response: {
        object: "realtime.response",
        id: "resp-fallback",
        status: "completed",
        status_details: null,
        output: [{
          id: "item-assistant-fallback",
          object: "realtime.item",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "You said captain of vibes." }],
        }],
        usage: null,
      },
    } as any, "conn-1");

    sinon.assert.calledTwice(messageAppService.saveMessage);
    const [savedUserInput] = messageAppService.saveMessage.firstCall.args;
    const [savedAssistantInput] = messageAppService.saveMessage.secondCall.args;
    const savedUserSource = savedUserInput.realtime?.source;
    const savedAssistantSource = savedAssistantInput.realtime?.source;

    expect(savedUserInput).to.deep.include({
      role: "user",
      conversationId: "conv-1",
    });
    expect(savedUserSource).to.not.be.undefined;
    expect(savedAssistantSource).to.not.be.undefined;
    expect(savedUserInput.content).to.deep.equal([{
      type: "text",
      contentItemId: savedUserSource?.contentItemId,
      text: "Captain of vibes",
    }]);
    expect(savedUserSource).to.deep.include({
      timelineItemId: "rt:item:item-user-fallback",
    });
    expect(savedAssistantSource?.turnId).to.equal(savedUserSource?.turnId);
  });

  it("reuses an in-flight user transcript save when assistant completion races completed transcription", async () => {
    let releaseUserSave: (() => void) | undefined;
    const userSaveGate = new Promise<void>(resolve => {
      releaseUserSave = resolve;
    });
    messageAppService.saveMessage.callsFake(async (message: any) => {
      if (message.role === "user") {
        await userSaveGate;

        return { id: "msg-user-raced", ...message } as any;
      }

      return { id: "msg-assistant-raced", ...message } as any;
    });

    await dispatcher.dispatch({
      type: "conversation.item.added",
      event_id: "event-raced-user-item-added",
      previous_item_id: null,
      item: {
        id: "item-user-raced",
        object: "realtime.item",
        type: "message",
        status: "completed",
        role: "user",
        content: [{ type: "input_audio", transcript: null }],
      },
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "conversation.item.input_audio_transcription.delta",
      event_id: "event-raced-transcript-delta",
      item_id: "item-user-raced",
      content_index: 0,
      delta: "Thank you so much.",
    } as any, "conn-1");

    const completedTranscript = dispatcher.dispatch({
      type: "conversation.item.input_audio_transcription.completed",
      event_id: "event-raced-transcript-completed",
      item_id: "item-user-raced",
      content_index: 0,
      transcript: "Thank you so much.",
    } as any, "conn-1");
    const assistantCompleted = dispatcher.dispatch({
      type: "response.done",
      event_id: "event-raced-response-done",
      response: {
        object: "realtime.response",
        id: "resp-raced",
        status: "completed",
        status_details: null,
        output: [{
          id: "item-assistant-raced",
          object: "realtime.item",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "You are welcome." }],
        }],
        usage: null,
      },
    } as any, "conn-1");

    await Promise.resolve();

    releaseUserSave?.();

    await Promise.all([completedTranscript, assistantCompleted]);

    const savedRoles = messageAppService.saveMessage.getCalls().map(call => call.args[0].role);

    expect(savedRoles).to.deep.equal(["user", "assistant"]);
    const completedUserMessages = responses.filter(response => (
      response.data?.type === "conversation.entry.completed"
      && response.data.role === "user"
    ));

    expect(completedUserMessages).to.have.length(1);
  });

  it("does not create user or assistant metadata for noise-only speech start and stop", async () => {
    await dispatcher.dispatch({
      type: "input_audio_buffer.speech_started",
      event_id: "event-speech-started",
      audio_start_ms: 0,
      item_id: "item-noise",
    } as any, "conn-1");

    await dispatcher.dispatch({
      type: "input_audio_buffer.speech_stopped",
      event_id: "event-speech-stopped",
      audio_end_ms: 50,
      item_id: "item-noise",
    } as any, "conn-1");

    expect(responses.some(response => response.data?.type === "conversation.entry.delta")).to.equal(false);
    expect(responses.some(response => response.data?.type === "conversation.entry.created")).to.equal(false);
    expect(responses.some(response => response.data?.timelineItemId)).to.equal(false);
    sinon.assert.notCalled(messageAppService.saveMessage);
  });

  it("emits canonical item interrupted for non-completed realtime responses", async () => {
    const responseDoneEvent = {
      type: "response.done",
      event_id: "event-cancelled",
      response: {
        object: "realtime.response",
        id: "resp-cancelled",
        status: "cancelled",
        status_details: { reason: "turn_detected" },
        output: [],
        usage: null,
      },
    } as any;

    await dispatcher.dispatch(responseDoneEvent, "conn-1");

    const itemInterruptedEvent = responses.find(response => response.data?.type === "conversation.entry.interrupted");

    expect(itemInterruptedEvent?.data).to.deep.include({
      type: "conversation.entry.interrupted",
      conversationId: "conv-1",
      reason: "cancelled",
    });
    expect(itemInterruptedEvent?.data.entryId).to.match(/^rt:entry:/);
    expect(responses.some(response => response.data?.type === "conversation.entry.completed")).to.equal(false);
    sinon.assert.notCalled(messageAppService.saveMessage);
    sinon.assert.notCalled(conversationResponseNotificationService.notifyCompletedResponse);
  });

  it("persists completed realtime intermediate content even when no tool call occurs", async () => {
    messageAppService.saveMessage.callsFake(async (message: any) => ({
      ...message,
      id: message.id ?? "msg-intermediate",
    }));

    const responseDoneEvent = {
      type: "response.done",
      event_id: "event-no-tool",
      response: {
        object: "realtime.response",
        id: "resp-no-tool",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-commentary",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [
              {
                type: "output_audio",
                transcript: "Let me think back to the start of our chat.",
              },
            ],
            phase: "commentary",
          },
          {
            id: "item-final-answer",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [
              {
                type: "output_audio",
                transcript: "You first asked how I was doing.",
              },
            ],
          },
        ],
        usage: null,
      },
    } as any;

    await dispatcher.dispatch(responseDoneEvent, "conn-1");

    sinon.assert.calledOnce(messageAppService.saveMessage);
    const [saveInput] = messageAppService.saveMessage.firstCall.args;

    expect(saveInput).to.deep.include({
      role: "assistant",
      conversationId: "conv-1",
    });
    expect(saveInput.id).to.be.a("string").and.not.empty;
    sinon.assert.calledWithMatch(contentMediaService.storeBinaryMedia, {
      type: "audio",
      data: sinon.match.instanceOf(Buffer),
      mimeType: "audio/wav",
    }, {
      userId: "user-1",
      conversationId: "conv-1",
      messageId: saveInput.id,
      origin: "realtime_audio",
      listed: false,
    });
    expect(saveInput.realtime?.source?.sessionId).to.match(/^rt:session:/);
    expect(saveInput.realtime?.source?.timelineItemId).to.match(/^rt:item:/);
    expect(saveInput.realtime?.source?.contentItemId).to.match(/^rt:content:text:/);
    expect(saveInput.content[0]).to.deep.include({
      type: "intermediate_text",
      text: "Let me think back to the start of our chat.",
    });
    const finalAssistantText = saveInput.content[1];

    expect(finalAssistantText).to.deep.include({
      type: "text",
      text: "You first asked how I was doing.",
    });
    expect(finalAssistantText.type).to.equal("text");

    if (finalAssistantText.type === "text") {
      expect(finalAssistantText.contentItemId).to.match(/^rt:content:text:/);
    }

    const canonicalMessageCompletedEvent = responses.find(response => response.data?.type === "conversation.entry.completed" && response.data.role === "assistant");

    expect(canonicalMessageCompletedEvent?.data.message).to.deep.include({
      id: saveInput.id,
      role: "assistant",
      conversationId: "conv-1",
    });
    expect(canonicalMessageCompletedEvent?.data).to.deep.include({
      entryRole: "assistant",
    });
    expect(canonicalMessageCompletedEvent?.data.message.content[0]).to.deep.include({
      type: "intermediate_text",
      text: "Let me think back to the start of our chat.",
    });
    expect(responses.some(response => response.data?.type === "message.intermediate.completed")).to.equal(false);
    expect(responses.some(response => response.data?.type === "message.completed")).to.equal(false);
    sinon.assert.calledOnce(conversationResponseNotificationService.notifyCompletedResponse);
    sinon.assert.notCalled(toolExecutor.execute);
    expect(errors).to.deep.equal([]);
  });

  it("does not persist redundant intermediate text when final text repeats it", async () => {
    messageAppService.saveMessage.callsFake(async (message: any) => ({
      id: "msg-redundant-intermediate",
      ...message,
    }));

    await dispatcher.dispatch({
      type: "response.done",
      event_id: "event-redundant-intermediate",
      response: {
        object: "realtime.response",
        id: "resp-redundant-intermediate",
        status: "completed",
        status_details: null,
        output: [
          {
            id: "item-commentary",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: "Sure, I'll check the weather again for Monroe, Michigan.",
              },
            ],
            phase: "commentary",
          },
          {
            id: "item-final-answer",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: "Sure, I'll check the weather again for Monroe, Michigan. It's still around 88 degrees Fahrenheit with cloudy skies.",
              },
            ],
          },
        ],
        usage: null,
      },
    } as any, "conn-1");

    sinon.assert.calledOnce(messageAppService.saveMessage);
    const [saveInput] = messageAppService.saveMessage.firstCall.args;

    expect(saveInput.content).to.have.length(1);
    expect(saveInput.content[0]).to.deep.include({
      type: "text",
      text: "Sure, I'll check the weather again for Monroe, Michigan. It's still around 88 degrees Fahrenheit with cloudy skies.",
    });
    expect(saveInput.content.some((item: any) => item.type === "intermediate_text")).to.equal(false);
  });
});

