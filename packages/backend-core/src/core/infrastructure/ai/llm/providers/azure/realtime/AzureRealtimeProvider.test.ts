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

const endpointPath = 'ai.llm.providers.azure.endpoints.realtimeWss';
const resource = 'example.openai.azure.com';
const endpoint = `https://${resource}/openai/realtime`;
const endpointKey = 'private-test-key';

function tick(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

class FakeWebSocket extends EventEmitter {
  public readonly sentPayloads: string[] = [];
  readonly close = sinon.stub();

  send(payload: string): void {
    this.sentPayloads.push(payload);
  }

  created(model = 'gpt-realtime-2.1'): void {
    this.emit('message', JSON.stringify({ type: 'session.created', session: { id: 'session-1', model } }));
  }

  updated(): void {
    this.emit('message', JSON.stringify({ type: 'session.updated', session: { id: 'session-1', model: 'gpt-realtime-2.1' } }));
  }

  async ready(): Promise<void> {
    await tick();
    this.emit('open');
    this.created();
    this.updated();
  }
}

class TestAzureRealtimeProvider extends AzureRealtimeProvider {
  public fakeWebSocket = new FakeWebSocket();

  public requestedUrl?: string;
  public requestedOptions?: WebSocket.ClientOptions;

  protected override createWebSocket(url: string, options: WebSocket.ClientOptions): WebSocket {
    this.requestedUrl = url;
    this.requestedOptions = options;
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
      requiresDurableRunForFunction: sandbox.stub().returns(false),
      getSchemasForFunctionNames: sandbox.stub().callsFake(names => toolRegistry.getAllSchemas().filter(schema => names.includes(schema.name))),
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
      getOptional: sandbox.stub(),
      getOptionalBoolean: sandbox.stub().withArgs('objectStorage.enabled').returns(false),
    } as unknown as sinon.SinonStubbedInstance<ConfigService>;
    configService.getOptional.withArgs(endpointPath).returns({ endpoint, endpointKey });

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
    await tick();
    provider.fakeWebSocket.emit('open');
    provider.fakeWebSocket.emit('close');
    await rejected;
    assert.equal(Reflect.get(provider, 'wsMap').has('closed-startup'), false);
  });

  it('advertises only GPT-Realtime-2.1 and returns independent model metadata', () => {
    expect(provider.getProviderInfo().enabled).to.equal(true);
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

      await provider.fakeWebSocket.ready();
      await connection;

      expect(provider.requestedUrl).to.equal(`wss://${resource}/openai/v1/realtime?model=gpt-realtime-2.1`);
      expect(provider.requestedOptions?.headers).to.include({ 'api-key': endpointKey });
      expect(provider.requestedOptions?.followRedirects).to.equal(false);
    });
  }

  it('preserves the gateway prefix and trims repeated slashes on a preview endpoint', async () => {
    configService.getOptional.withArgs(endpointPath).returns({
      endpoint: `https://${resource}/gateway/openai/realtime////`,
      endpointKey,
    });
    const connection = provider.openConnectionIfNotExists('gateway', { tools: [] });
    await provider.fakeWebSocket.ready();
    await connection;
    expect(provider.requestedUrl).to.equal(`wss://${resource}/gateway/openai/v1/realtime?model=gpt-realtime-2.1`);
  });

  for (const url of [`https://${resource}/`, `wss://${resource}/openai/realtime`, `wss://${resource}/openai/v1/realtime`]) {
    it(`maps a deployment on ${url} without changing the public model ID`, async () => {
      configService.getOptional.withArgs(endpointPath).returns({
        endpoint: url, endpointKey, deployment: 'my-private-voice',
      });
      const connection = provider.openConnectionIfNotExists('custom', { model: 'gpt-realtime-2.1' });
      await provider.fakeWebSocket.ready();
      await connection;

      expect(provider.requestedUrl).to.equal(`wss://${resource}/openai/v1/realtime?model=my-private-voice`);
      expect(provider.getProviderInfo().defaultModel).to.equal('gpt-realtime-2.1');
      assert.doesNotMatch(JSON.stringify(provider.getProviderInfo()), /my-private-voice|private-test-key/);
    });
  }

  it('disables unavailable Realtime configuration before making any socket request', async () => {
    for (const configuration of [
      undefined, { endpoint }, { endpointKey }, { endpoint, endpointKey: ' ' },
      { endpoint: `ws://${resource}`, endpointKey },
      { endpoint: `${endpoint}?api-key=embedded`, endpointKey },
      { endpoint, endpointKey, deployment: 'bad&deployment' },
    ]) {
      configService.getOptional.withArgs(endpointPath).returns(configuration);
      expect(provider.getProviderInfo().enabled).to.equal(false);
      await assert.rejects(provider.openConnectionIfNotExists('unavailable'));
    }
    expect(provider.requestedUrl).to.be.undefined;
  });

  it('validates the model and waits for Azure to accept the audio configuration before replaying history', async () => {
    const socket = provider.fakeWebSocket;
    const connection = provider.openConnectionIfNotExists('history', {
      voice: 'cedar',
      conversationHistory: [{ role: 'user', content: [{ type: 'text', text: 'Previous conversation' }] }],
    });
    let connected = false;
    const ready = connection.then(() => { connected = true; });
    await tick();
    socket.emit('open');
    expect(socket.sentPayloads).to.be.empty;
    socket.created();
    await tick();

    expect(connected).to.equal(false);
    expect(socket.sentPayloads).to.have.length(1);
    const { type, session } = JSON.parse(socket.sentPayloads[0]);
    expect(type).to.equal('session.update');
    expect(session.type).to.equal('realtime');
    expect(session.output_modalities).to.deep.equal(['audio']);
    expect(session.audio.input.transcription.model).to.equal('whisper-1');
    expect(session.audio.input.turn_detection.type).to.equal('server_vad');
    expect(session.audio.output.voice).to.equal('cedar');
    expect(session).not.to.have.any.keys('voice', 'turn_detection', 'input_audio_transcription', 'modalities');

    socket.updated();
    await ready;
    expect(socket.sentPayloads).to.have.length(2);
    const history = JSON.parse(socket.sentPayloads[1]);
    expect(history.type).to.equal('conversation.item.create');
    expect(history.item.content[0].text).to.equal('Previous conversation');
  });

  it('requests text-only output without legacy modalities on v1', async () => {
    const connection = provider.openConnectionIfNotExists('text', { useAudio: false });
    await provider.fakeWebSocket.ready();
    await connection;
    await provider.sendText('Hello', 'text');

    const [update, , request] = provider.fakeWebSocket.sentPayloads.map(message => JSON.parse(message));
    expect(update.session.type).to.equal('realtime');
    expect(update.session.output_modalities).to.deep.equal(['text']);
    expect(update.session).not.to.have.any.keys('audio', 'modalities');
    expect(request.type).to.equal('response.create');
    expect(request.response.output_modalities).to.deep.equal(['text']);
    expect(request.response).not.to.have.property('modalities');
  });

  it('accepts a dated snapshot of the selected model', async () => {
    const connection = provider.openConnectionIfNotExists('snapshot');
    await tick();
    const socket = provider.fakeWebSocket;
    socket.emit('open');
    socket.created('gpt-realtime-2.1-2026-11-01');
    socket.updated();
    expect(await connection).to.equal(socket);
  });

  it('times out an unacknowledged update and ignores its late reply after retry', async () => {
    const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = provider.fakeWebSocket;
    const connection = provider.openConnectionIfNotExists('timeout', {
      conversationHistory: [{ role: 'user', content: [{ type: 'text', text: 'Previous conversation' }] }],
    });
    const rejected = assert.rejects(connection, /timed out/);
    await tick();
    first.emit('open');
    first.created();
    await clock.tickAsync(20_000);
    await rejected;
    sinon.assert.calledOnce(first.close);

    provider.fakeWebSocket = new FakeWebSocket();
    const retry = provider.openConnectionIfNotExists('timeout');
    await provider.fakeWebSocket.ready();
    first.updated();
    expect(await retry).to.equal(provider.fakeWebSocket);
    expect(first.sentPayloads).to.have.length(1);
    expect(clock.countTimers()).to.equal(0);
  });

  it('rejects a deployment backed by a different model before sending any session data', async () => {
    const connection = provider.openConnectionIfNotExists('wrong-model', {
      instructions: 'Private instructions',
      conversationHistory: [{ role: 'user', content: [{ type: 'text', text: 'Previous conversation' }] }],
    });
    const rejected = assert.rejects(connection, /gpt-realtime-2\.1/);
    await tick();
    provider.fakeWebSocket.emit('open');
    provider.fakeWebSocket.created('gpt-live-1.1');
    await rejected;

    expect(provider.fakeWebSocket.sentPayloads).to.be.empty;
    sinon.assert.calledOnce(provider.fakeWebSocket.close);
    expect(Reflect.get(provider, 'wsMap').has('wrong-model')).to.equal(false);
  });

  it('rejects a failed session update without exposing provider content or replaying history', async () => {
    const connection = provider.openConnectionIfNotExists('refused', {
      conversationHistory: [{ role: 'user', content: [{ type: 'text', text: 'Previous conversation' }] }],
    });
    const rejected = assert.rejects(connection, (error: Error) => {
      assert.doesNotMatch(error.message, /private-test-key/);
      return true;
    });
    await tick();
    const socket = provider.fakeWebSocket;
    socket.emit('open');
    socket.created();
    socket.emit('message', JSON.stringify({
      type: 'error', error: { code: 'invalid_request_error', message: `Provider details ${endpointKey}` },
    }));
    await rejected;
    socket.updated();

    expect(socket.sentPayloads).to.have.length(1);
    expect(Reflect.get(provider, 'wsMap').has('refused')).to.equal(false);
    for (const log of [loggerService.debug, loggerService.info, loggerService.warn, loggerService.error]) {
      assert.doesNotMatch(JSON.stringify(log.args), /private-test-key/);
    }
  });

  for (const [statusCode, reason] of [
    [400, /deployment/], [401, /access/], [403, /access/], [404, /deployment/], [429, /quota/], [503, /connect/],
  ] as const) {
    it(`explains an Azure HTTP ${statusCode} without exposing the request or provider content`, async () => {
      const connection = provider.openConnectionIfNotExists('error');
      const rejected = assert.rejects(connection, (error: Error) => {
        assert.match(error.message, reason);
        assert.doesNotMatch(error.message, /private-test-key|example\.openai/);
        return true;
      });
      await tick();
      const response = { statusCode, statusMessage: endpointKey, resume: sandbox.stub() };
      provider.fakeWebSocket.emit('unexpected-response', { url: provider.requestedUrl }, response);
      await rejected;

      sinon.assert.calledOnce(response.resume);
      sinon.assert.calledOnce(provider.fakeWebSocket.close);
      expect(Reflect.get(provider, 'wsMap').has('error')).to.equal(false);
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

    await provider.fakeWebSocket.ready();
    await openPromise;

    const sessionUpdate = JSON.parse(provider.fakeWebSocket.sentPayloads[0]);
    const toolNames = sessionUpdate.session.tools.map((tool: { name: string }) => tool.name);

    expect(toolNames).to.deep.equal([
      'approval_required_calculator',
      'submit_tool_approval_decision',
    ]);
  });

  it('offers work lookup and explicit tracking review without durable operations', async () => {
    const names = ['find_work', 'control_tracking', 'propose_delegation', 'propose_routine', 'durable_action'];
    toolRegistry.getAllSchemas.returns(names.map(name => ({ name, description: name })));
    toolRegistry.requiresDurableRunForFunction.withArgs('durable_action').returns(true);
    for (const name of ['control_tracking', 'propose_delegation', 'propose_routine'])
      toolRegistry.getApprovalPolicyForFunction.withArgs(name).returns({ mode: 'always', mandatory: true });

    const opened = provider.openConnectionIfNotExists('activity-review', { tools: names.map(name => ({ name })) });
    await provider.fakeWebSocket.ready();
    await opened;

    const update = JSON.parse(provider.fakeWebSocket.sentPayloads[0]);
    expect(update.session.tools.map((tool: { name: string }) => tool.name)).to.deep.equal([
      'find_work', 'control_tracking', 'submit_tool_approval_decision',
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

    await provider.fakeWebSocket.ready();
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
