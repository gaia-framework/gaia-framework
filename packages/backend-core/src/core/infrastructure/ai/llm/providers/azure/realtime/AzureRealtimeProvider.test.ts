import { expect, use } from 'chai';
import chaiAsPromised from 'chai-as-promised';
use(chaiAsPromised);
import { EventEmitter } from 'node:events';
import sinon from 'sinon';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { AppError } from '../../../../../../../shared/types/errorTypes.js';
import { AzureRealtimeProvider } from './AzureRealtimeProvider.js';
import { LoggerService } from '../../../../../../domain/ports/services/LoggerService.js';
import { MessageAppService } from '../../../../../../application/services/messages/MessageAppService.js';
import { ConnectionContextService } from '../../../../../../domain/ports/services/realtime/ConnectionContextService.js';
import type { ContentMediaService } from '../../../../../../domain/ports/services/media/ContentMediaService.js';
import { ConfigService } from '@gaia-framework/config';
import { ToolRegistry } from '../../../../tools/registry/ToolRegistry.js';
import { ToolExecutor } from '../../../../tools/base/ToolExecutor.js';
import { RealtimeWorkingContextRegistry } from '../../../../../../application/services/realtime/RealtimeWorkingContextRegistry.js';

class FakeWebSocket extends EventEmitter {
  public readonly sentPayloads: string[] = [];

  send(payload: string): void {
    this.sentPayloads.push(payload);
  }
}

class TestAzureRealtimeProvider extends AzureRealtimeProvider {
  public fakeWebSocket = new FakeWebSocket();

  public requestedUrl?: string;

  protected override createWebSocket(url: string): WebSocket {
    this.requestedUrl = url;
    return this.fakeWebSocket as unknown as WebSocket;
  }
}

describe('AzureRealtimeProvider', () => {
  let sandbox: sinon.SinonSandbox;
  let provider: TestAzureRealtimeProvider;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let toolExecutor: sinon.SinonStubbedInstance<ToolExecutor>;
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
    toolExecutor = {} as sinon.SinonStubbedInstance<ToolExecutor>;
    toolRegistry = {
      getAllSchemas: sandbox.stub().returns([]),
      resolveForUser: sandbox.stub().callsFake(async (_user, refs) => refs ?? toolRegistry.getAllSchemas().map(schema => ({ name: schema.name }))),
      getSchemasForReferences: sandbox.stub().callsFake(names => toolRegistry.getAllSchemas().filter(schema => names.includes(schema.name))),
      getApprovalPolicyForFunction: sandbox.stub(),
    } as unknown as sinon.SinonStubbedInstance<ToolRegistry>;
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
      get: sandbox.stub().returns({ endpoint: 'wss://azure.example/realtime', endpointKey: 'azure-key' }),
      getOptionalBoolean: sandbox.stub().withArgs('objectStorage.enabled').returns(false),
    } as unknown as sinon.SinonStubbedInstance<ConfigService>;

    provider = new TestAzureRealtimeProvider(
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

  it('rejects a closed startup with an Error and clears the cached connection', async () => {
    const connection = provider.openConnectionIfNotExists('closed-startup', { tools: [] });
    const rejected = assert.rejects(connection, { name: 'Error', message: 'WebSocket closed' });
    await new Promise<void>(resolve => setImmediate(resolve));
    provider.fakeWebSocket.emit('open');
    provider.fakeWebSocket.emit('close');
    await rejected;
    assert.equal(Reflect.get(provider, 'wsMap').has('closed-startup'), false);
  });

  it('advertises only GPT-Realtime-2.1 and returns independent model metadata', () => {
    expect(provider.getProviderInfo().defaultModel).to.equal('gpt-realtime-2.1');
    expect(provider.getModels()).to.deep.equal([
      { id: 'gpt-realtime-2.1', displayName: 'GPT-Realtime-2.1' },
    ]);
    provider.getModels()[0].displayName = 'Changed';
    expect(provider.getModels()[0].displayName).to.equal('GPT-Realtime-2.1');
  });

  for (const model of [undefined, ' gpt-realtime-2.1 ', '']) {
    it(`connects to the 2.1 deployment for model ${JSON.stringify(model)}`, async () => {
      const connection = provider.openConnectionIfNotExists('current-model', { model, tools: [] });

      await new Promise<void>(resolve => setImmediate(resolve));

      provider.fakeWebSocket.emit('open');
      provider.fakeWebSocket.emit('message', JSON.stringify({ type: 'session.created' }));

      await connection;

      const url = new URL(provider.requestedUrl!);

      expect(url.searchParams.get('deployment')).to.equal('gpt-realtime-2.1');
    });
  }

  for (const model of ['gpt-realtime-1.5', 'gpt-realtime-2']) {
    it(`rejects retired ${model} before opening an Azure socket`, async () => {
      for (const existing of [false, true]) {
        if (existing) Reflect.set(provider, 'wsMap', new Map([['retired-model', provider.fakeWebSocket]]));
        try {
          await provider.openConnectionIfNotExists('retired-model', { model: ` ${model} ` });
          expect.fail('Expected retired model to reject');
        } catch (error) {
          expect(error).to.be.instanceOf(AppError);
          expect((error as AppError).code).to.equal('invalid_realtime_model');
          expect((error as AppError).details).to.deep.equal({ provider: 'azure', model });
        }
      }
      expect(provider.requestedUrl).to.be.undefined;
      expect(provider.fakeWebSocket.sentPayloads).to.deep.equal([]);
    });
  }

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
      voice: 'marin',
    });

    await new Promise<void>(resolve => setImmediate(resolve));

    provider.fakeWebSocket.emit('open');
    provider.fakeWebSocket.emit(
      'message',
      JSON.stringify({
        type: 'session.created',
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
      voice: 'marin',
    });

    await new Promise<void>(resolve => setImmediate(resolve));

    provider.fakeWebSocket.emit('open');
    provider.fakeWebSocket.emit(
      'message',
      JSON.stringify({
        type: 'session.created',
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

  it('normalizes conversation.item.created events into the shared canonical handler', async () => {
    const responseListener = sandbox.stub();
    provider.onResponse(responseListener);

    await provider.handleIncomingMessage(
      JSON.stringify({
        type: 'conversation.item.created',
        event_id: 'evt-1',
        previous_item_id: null,
        item: {
          id: 'item-1',
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Hello from Azure.' }],
        },
      }),
      'connection-1'
    );

    const itemAdded = responseListener
      .getCalls()
      .map(call => call.args[0].data)
      .find(data => data.type === 'conversation.item.added');

    expect(itemAdded?.item).to.deep.include({
      id: 'item-1',
      role: 'user',
    });
  });

  it('delegates realtime tool approval decisions to the shared registry', async () => {
    await expect(provider.submitToolApprovalDecision('connection-1', {
      approvalRequestId: 'missing-approval',
      decision: 'approve',
      userId: 'user-1',
      source: 'ui',
    })).to.be.rejectedWith('Realtime approval request not found');
  });
});
