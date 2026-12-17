import { expect, use } from 'chai';
import chaiAsPromised from 'chai-as-promised';
use(chaiAsPromised);
import { EventEmitter } from 'node:events';
import sinon from 'sinon';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { XAIRealtimeProvider } from './XAIRealtimeProvider.js';
import { LoggerService } from '../../../../../../domain/ports/services/LoggerService.js';
import { MessageAppService } from '../../../../../../application/services/messages/MessageAppService.js';
import { ConnectionContextService } from '../../../../../../domain/ports/services/realtime/ConnectionContextService.js';
import type { ContentMediaService } from '../../../../../../domain/ports/services/media/ContentMediaService.js';
import { ConfigService } from '@gaia-framework/config';
import { ToolRegistry } from '../../../../tools/registry/ToolRegistry.js';
import { DefaultToolExecutor } from '../../../../tools/executors/DefaultToolExecutor.js';
import { RealtimeWorkingContextRegistry } from '../../../../../../application/services/realtime/RealtimeWorkingContextRegistry.js';

class FakeWebSocket extends EventEmitter {
  public readonly sentPayloads: string[] = [];

  send(payload: string): void {
    this.sentPayloads.push(payload);
  }
}

class TestXAIRealtimeProvider extends XAIRealtimeProvider {
  public fakeWebSocket = new FakeWebSocket();

  protected override createWebSocket(): WebSocket {
    return this.fakeWebSocket as unknown as WebSocket;
  }
}

describe('XAIRealtimeProvider', () => {
  let sandbox: sinon.SinonSandbox;
  let provider: TestXAIRealtimeProvider;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let toolExecutor: sinon.SinonStubbedInstance<DefaultToolExecutor>;
  let toolRegistry: sinon.SinonStubbedInstance<ToolRegistry>;
  let connectionContextService: sinon.SinonStubbedInstance<ConnectionContextService>;
  let messageAppService: sinon.SinonStubbedInstance<MessageAppService>;
  let contentMediaService: sinon.SinonStubbedInstance<ContentMediaService>;
  let configService: sinon.SinonStubbedInstance<ConfigService>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerService = {
      info: sandbox.stub(),
      debug: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    toolExecutor = {
      execute: sandbox.stub().resolves({ result: 11 }),
    } as unknown as sinon.SinonStubbedInstance<DefaultToolExecutor>;
    toolRegistry = sandbox.createStubInstance(ToolRegistry);
    toolRegistry.getAllSchemas.returns([]);
    toolRegistry.resolveForUser.callsFake(async (_user, refs) =>
      refs ? [...refs] : toolRegistry.getAllSchemas().map(schema => ({ name: schema.name })));
    toolRegistry.getSchemasForFunctionNames.callsFake(names =>
      toolRegistry.getAllSchemas().filter(schema => names.includes(schema.name)));
    toolRegistry.getSchemasForReferences.callsFake(names =>
      toolRegistry.getAllSchemas().filter(schema => names.includes(schema.name)));
    toolRegistry.findToolForFunction.returns({ id: 'approval_demo', config: {} } as never);
    connectionContextService = {
      getConversationId: sandbox.stub().returns('conversation-1'),
      getUserId: sandbox.stub().returns('user-1'),
    } as unknown as sinon.SinonStubbedInstance<ConnectionContextService>;
    messageAppService = {
      saveMessage: sandbox.stub().resolves({ id: 'message-1', content: [] }),
      updateMessageContent: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<MessageAppService>;
    contentMediaService = {} as sinon.SinonStubbedInstance<ContentMediaService>;
    configService = {
      getString: sandbox.stub().returns('xai-test-key'),
      getOptionalBoolean: sandbox.stub().withArgs('objectStorage.enabled').returns(false),
    } as unknown as sinon.SinonStubbedInstance<ConfigService>;

    provider = new TestXAIRealtimeProvider(
      loggerService,
      toolExecutor,
      toolRegistry,
      connectionContextService,
      messageAppService,
      contentMediaService,
      { notifyCompletedResponse: sandbox.stub().resolves() } as any,
      new RealtimeWorkingContextRegistry(),
      configService,
      {
        defaultSystemMessage: "test system prompt",
        memoryMessagePrefix: "test memory prompt",
        conversationRecapInstructions: "test recap prompt",
      },
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('normalizes startup closure diagnostics without retaining a failed socket', async () => {
    const connection = provider.openConnectionIfNotExists('closed-startup', { tools: [] });
    const rejected = assert.rejects(connection, {
      name: 'Error', message: 'xAI WebSocket closed with connectionId: closed-startup code: 1006',
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    provider.fakeWebSocket.emit('open');
    provider.fakeWebSocket.emit('close', 1006, Buffer.from('interrupted'));
    await rejected;
    assert.equal(Reflect.get(provider, 'wsMap').has('closed-startup'), false);
  });

  it('preserves upstream Error identity when startup fails', async () => {
    const connection = provider.openConnectionIfNotExists('failed-startup', { tools: [] });
    const failure = new Error('transport unavailable');
    const rejected = assert.rejects(connection, error => error === failure);
    await new Promise<void>(resolve => setImmediate(resolve));
    provider.fakeWebSocket.emit('error', failure);
    await rejected;
  });

  it('normalizes xAI text delta events to the canonical response output text delta payload', async () => {
    const responseListener = sandbox.stub();
    provider.onResponse(responseListener);

    await provider.handleIncomingMessage(
      JSON.stringify({
        type: 'response.text.delta',
        event_id: 'evt-1',
        response_id: 'resp-1',
        item_id: 'item-1',
        output_index: 0,
        content_index: 0,
        delta: 'Hello',
      }),
      'connection-1'
    );

    const outputTextDelta = responseListener
      .getCalls()
      .map(call => call.args[0].data)
      .find(data => data.type === 'response.output_text.delta');

    expect(outputTextDelta).to.include({
      type: 'response.output_text.delta',
      delta: 'Hello',
    });
  });

  it('persists transcription completed events using the shared realtime registry behavior', async () => {
    await provider.handleIncomingMessage(
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        event_id: 'evt-1',
        item_id: 'item-1',
        content_index: 0,
        transcript: 'Hello there',
      }),
      'connection-1'
    );

    sinon.assert.calledOnce(messageAppService.saveMessage as sinon.SinonStub);
    expect((messageAppService.saveMessage as sinon.SinonStub).firstCall.args[0]).to.deep.include({
      conversationId: 'conversation-1',
      role: 'user',
    });
    expect((messageAppService.saveMessage as sinon.SinonStub).firstCall.args[0].content[0]).to.deep.include({
      type: 'text',
      text: 'Hello there',
    });
    expect((messageAppService.saveMessage as sinon.SinonStub).firstCall.args[0].content[0].contentItemId).to.be.a('string');
  });

  it('treats session.updated as the ready signal for xAI realtime configure', async () => {
    const openPromise = provider.openConnectionIfNotExists('connection-1', {
      useAudio: true,
      instructions: 'Act like a cat',
      tools: [],
      voice: 'ara',
    });

    await new Promise<void>(resolve => setImmediate(resolve));

    provider.fakeWebSocket.emit('open');
    provider.fakeWebSocket.emit(
      'message',
      JSON.stringify({
        type: 'session.updated',
        event_id: 'evt-1',
        session: {
          id: 'session-1',
        },
      })
    );

    const socket = await openPromise;

    expect(socket).to.equal(provider.fakeWebSocket as unknown as WebSocket);
    expect(provider.fakeWebSocket.sentPayloads).to.have.length(1);

    const sessionUpdate = JSON.parse(provider.fakeWebSocket.sentPayloads[0]);

    expect(sessionUpdate).to.deep.include({ type: 'session.update' });
    expect(sessionUpdate.session.voice).to.equal('ara');
  });

  it('hydrates prepared conversation history before resolving realtime configure', async () => {
    let resolvedPayloadCount = 0;

    const openPromise = provider.openConnectionIfNotExists('connection-1', {
      useAudio: true,
      instructions: 'Act like a cat',
      tools: [],
      voice: 'ara',
      conversationHistory: [
        {
          role: 'user',
          content: [{ type: 'text', text: 'What did I ask before?' }],
        },
        {
          role: 'assistant',
          content: [
            { type: 'intermediate_text', text: 'Checking...' },
            { type: 'text', text: 'You asked about the weather.' },
          ],
        },
      ],
    }).then(socket => {
      resolvedPayloadCount = provider.fakeWebSocket.sentPayloads.length;

      return socket;
    });

    await new Promise<void>(resolve => setImmediate(resolve));

    provider.fakeWebSocket.emit('open');
    provider.fakeWebSocket.emit(
      'message',
      JSON.stringify({
        type: 'session.updated',
        event_id: 'evt-1',
        session: {
          id: 'session-1',
        },
      })
    );

    await openPromise;

    expect(resolvedPayloadCount).to.equal(3);

    const userHydration = JSON.parse(provider.fakeWebSocket.sentPayloads[1]);
    const assistantHydration = JSON.parse(provider.fakeWebSocket.sentPayloads[2]);

    expect(userHydration).to.deep.equal({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'What did I ask before?' }],
      },
    });
    expect(assistantHydration).to.deep.equal({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'You asked about the weather.' }],
      },
    });
  });

  it('includes the realtime approval decision tool when tools are enabled', async () => {
    toolRegistry.getAllSchemas.returns([
      {
        name: 'approval_required_calculator',
        description: 'Calculator that requires approval.',
        parameters: {
          type: 'object',
          properties: {},
        },
      }
    ]);

    const openPromise = provider.openConnectionIfNotExists('connection-approval-tools', {
      useAudio: true,
      voice: 'ara',
    });

    await new Promise<void>(resolve => setImmediate(resolve));

    provider.fakeWebSocket.emit('open');
    provider.fakeWebSocket.emit(
      'message',
      JSON.stringify({
        type: 'session.updated',
        event_id: 'evt-1',
        session: {
          id: 'session-1',
        },
      })
    );

    await openPromise;

    const sessionUpdate = JSON.parse(provider.fakeWebSocket.sentPayloads[0]);
    const toolNames = sessionUpdate.session.tools.map((tool: { name: string }) => tool.name);

    expect(toolNames).to.deep.equal([
      'approval_required_calculator',
      'submit_tool_approval_decision',
    ]);
  });

  it('does not include the realtime approval decision tool when tools are disabled', async () => {
    toolRegistry.getAllSchemas.returns([
      {
        name: 'approval_required_calculator',
        description: 'Calculator that requires approval.',
        parameters: {
          type: 'object',
          properties: {},
        },
      }
    ]);

    const openPromise = provider.openConnectionIfNotExists('connection-no-tools', {
      useAudio: true,
      tools: [],
      voice: 'ara',
    });

    await new Promise<void>(resolve => setImmediate(resolve));

    provider.fakeWebSocket.emit('open');
    provider.fakeWebSocket.emit(
      'message',
      JSON.stringify({
        type: 'session.updated',
        event_id: 'evt-1',
        session: {
          id: 'session-1',
        },
      })
    );

    await openPromise;

    const sessionUpdate = JSON.parse(provider.fakeWebSocket.sentPayloads[0]);

    expect(sessionUpdate.session.tools).to.deep.equal([]);
  });

  it('delegates realtime tool approval decisions to the shared registry', async () => {
    await expect(provider.submitToolApprovalDecision('connection-1', {
      approvalRequestId: 'missing-approval',
      decision: 'approve',
      userId: 'user-1',
      source: 'ui',
    })).to.be.rejectedWith('Realtime approval request not found');
  });

  it('submits UI approval decisions directly as the original gated tool output', async () => {
    const responseListener = sandbox.stub();
    provider.onResponse(responseListener);
    toolRegistry.getApprovalPolicyForFunction.withArgs('approval_required_calculator').returns({
      mode: 'always',
      summary: 'Approve calculator',
    } as any);
    toolRegistry.getAllSchemas.returns([{ name: 'approval_required_calculator', description: 'Calculate' }]);
    const openPromise = provider.openConnectionIfNotExists('connection-1', {
      useAudio: true,
      tools: [{ name: 'approval_required_calculator' }],
      voice: 'ara',
    });

    await new Promise<void>(resolve => setImmediate(resolve));

    provider.fakeWebSocket.emit('open');
    provider.fakeWebSocket.emit(
      'message',
      JSON.stringify({
        type: 'session.updated',
        event_id: 'evt-session-updated',
        session: {
          id: 'session-1',
        },
      })
    );

    await openPromise;

    provider.fakeWebSocket.sentPayloads.length = 0;

    await provider.handleIncomingMessage(
      JSON.stringify({
        type: 'response.done',
        event_id: 'evt-approval-required',
        response: {
          id: 'resp-approval-required',
          object: 'realtime.response',
          status: 'completed',
          status_details: null,
          output: [
            {
              id: 'item-gated-tool',
              object: 'realtime.item',
              type: 'function_call',
              status: 'completed',
              call_id: 'call-original-tool',
              name: 'approval_required_calculator',
              arguments: '{"left":15,"right":4,"operation":"subtract"}',
            },
          ],
          usage: null,
        },
      }),
      'connection-1'
    );

    const approvalRequiredEvent = responseListener
      .getCalls()
      .map(call => call.args[0].data)
      .find(data => data.contentItem?.status === 'requires_approval');
    const approvalRequestId = approvalRequiredEvent?.contentItem?.pendingApproval?.approvalRequestId;

    expect(approvalRequestId).to.be.a('string');

    responseListener.resetHistory();
    provider.fakeWebSocket.sentPayloads.length = 0;

    await provider.submitToolApprovalDecision('connection-1', {
      approvalRequestId,
      decision: 'approve',
      userId: 'user-1',
      source: 'ui',
    });

    sinon.assert.calledOnceWithExactly(toolExecutor.execute as sinon.SinonStub, {
      toolName: 'approval_required_calculator',
      toolArguments: '{"left":15,"right":4,"operation":"subtract"}',
      providerToolCallId: 'call-original-tool',
      context: {
        userId: 'user-1',
        selectedFunctionNames: ['approval_required_calculator', 'submit_tool_approval_decision'],
        conversation: {
          id: 'conversation-1',
          workingContext: { messageIds: [] },
        },
      },
    });
    expect(provider.fakeWebSocket.sentPayloads).to.have.length(1);
    expect(JSON.parse(provider.fakeWebSocket.sentPayloads[0])).to.deep.equal({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: 'call-original-tool',
        output: JSON.stringify({ result: 11 }),
      },
    });
    expect(provider.fakeWebSocket.sentPayloads[0]).to.not.contain('submit_tool_approval_decision');

    const continuationEvent = responseListener
      .getCalls()
      .map(call => call.args[0].data)
      .find(data => data.type === 'realtime.response.continuation.waiting_for_playback');

    expect(continuationEvent).to.deep.include({
      responseId: 'resp-approval-required',
      reason: 'tool_outputs_ready',
    });
  });

  it('rejects unsupported xAI realtime voices before opening the session', async () => {
    await expect(provider.openConnectionIfNotExists('connection-invalid-voice', {
      useAudio: true,
      voice: 'not-a-voice',
    })).to.be.rejectedWith("Invalid realtime voice 'not-a-voice' for provider 'xai'.");
  });

  it('does not treat session.created alone as the ready signal for xAI realtime configure', async () => {
    let resolved = false;

    const openPromise = provider.openConnectionIfNotExists('connection-1', {
      useAudio: true,
      instructions: 'Act like a cat',
      tools: [],
    }).then(() => {
      resolved = true;
    });

    await new Promise<void>(resolve => setImmediate(resolve));

    provider.fakeWebSocket.emit('open');
    provider.fakeWebSocket.emit(
      'message',
      JSON.stringify({
        type: 'session.created',
        event_id: 'evt-created',
        session: {
          id: 'session-1',
        },
      })
    );

    await Promise.resolve();

    expect(resolved).to.equal(false);

    provider.fakeWebSocket.emit(
      'message',
      JSON.stringify({
        type: 'session.updated',
        event_id: 'evt-updated',
        session: {
          id: 'session-1',
        },
      })
    );

    await openPromise;

    expect(resolved).to.equal(true);
  });
});
