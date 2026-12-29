import 'reflect-metadata';
import { expect } from 'chai';
import { rejects } from 'node:assert/strict';
import sinon from 'sinon';
import { InteractionStatus } from '@google/genai';
import WebSocket from 'ws';
import { EventEmitter } from 'node:events';
import { GoogleRealtimeProvider, VertexRealtimeProvider } from './GoogleRealtimeProvider.js';
import { VoiceModelCatalogService } from '../../../../../../application/services/voice/session/VoiceModelCatalogService.js';
import { SpeechProviderFactory } from '../../../../../../domain/factories/speech/SpeechProviderFactory.js';
import { OpenAILiveProvider } from '../../openai/live/OpenAILiveProvider.js';
import { DefaultToolExecutor } from '../../../../tools/executors/DefaultToolExecutor.js';
import { ToolRegistry } from '../../../../tools/registry/ToolRegistry.js';
import { SpecTool } from '../../../../tools/base/SpecTool.js';
import { ConfigService } from '@gaia-framework/config';
import { RealtimeTranscriptSession } from '../../../../../../application/services/realtime/RealtimeTranscriptSession.js';
import { RealtimeWorkingContextRegistry } from '../../../../../../application/services/realtime/RealtimeWorkingContextRegistry.js';
import type { ConnectionContextService } from '../../../../../../domain/ports/services/realtime/ConnectionContextService.js';
import type { LoggerService } from '../../../../../../domain/ports/services/LoggerService.js';
import { MessageAppServiceImpl } from '../../../../../../application/services/messages/MessageAppServiceImpl.js';
import { ConversationServiceImpl } from '../../../../../../domain/services/conversations/ConversationServiceImpl.js';
import { DefaultContentMediaService } from '../../../../../../application/services/media/DefaultContentMediaService.js';

class TestProvider extends GoogleRealtimeProvider {
  socketFactory!: () => WebSocket;
  protected override createSocket(): WebSocket { return this.socketFactory(); }
}

describe('GoogleRealtimeProvider', () => {
  const sandbox = sinon.createSandbox();
  let provider: TestProvider;
  let socket: sinon.SinonStubbedInstance<WebSocket>;
  let events: EventEmitter;
  let responses: sinon.SinonStub;
  let tools: sinon.SinonStubbedInstance<ToolRegistry>;
  let executor: sinon.SinonStubbedInstance<DefaultToolExecutor>;
  let messages: sinon.SinonStubbedInstance<MessageAppServiceImpl>;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let dependencies: ConstructorParameters<typeof GoogleRealtimeProvider>;
  beforeEach(() => {
    const logger = { info: sandbox.stub(), debug: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub() } as unknown as LoggerService;
    tools = sandbox.createStubInstance(ToolRegistry);
    tools.getAllSchemas.returns([]);
    tools.getSchemasForFunctionNames.returns([]);
    tools.getSchemasForReferences.returns([]);
    tools.resolveForUser.resolves([]);
    messages = sandbox.createStubInstance(MessageAppServiceImpl);
    messages.saveMessage.callsFake(async message => ({ ...message, id: 'saved' }) as never);
    const conversations = sandbox.createStubInstance(ConversationServiceImpl);
    conversations.getConversation.resolves({ id: 'conversation' } as never);
    executor = sandbox.createStubInstance(DefaultToolExecutor);
    config = sandbox.createStubInstance(ConfigService);
    config.getOptionalString.withArgs('ai.llm.providers.google.apiKey').returns('test-key');
    messages.updateMessageContent.callsFake(async (id, content) => ({ id, content } as never));
    dependencies = [logger, executor, tools,
      { getUserId: () => 'owner', getConversationId: () => 'conversation' } as ConnectionContextService,
      config, { defaultSystemMessage: 'Test', memoryMessagePrefix: '', conversationRecapInstructions: '' }, new RealtimeWorkingContextRegistry(), messages, conversations, sandbox.createStubInstance(DefaultContentMediaService)];
    provider = new TestProvider(...dependencies);
    socket = sandbox.createStubInstance(WebSocket);
    events = new EventEmitter();
    socket.on.callsFake(((event: string, listener: (...args: unknown[]) => void) => {
      events.on(event, listener);

      return socket;
    }) as typeof socket.on);
    Object.defineProperty(socket, 'readyState', { value: WebSocket.OPEN });
    Object.defineProperty(socket, 'bufferedAmount', { value: 0 });
    provider.socketFactory = sandbox.stub().returns(socket);
    provider.onError(sandbox.stub());
    responses = sandbox.stub();
    provider.onResponse(responses);
  });
  afterEach(() => {
    provider.closeConnection('one');
    sandbox.restore();
  });
  async function open(model?: string) {
    const promise = provider.openConnectionIfNotExists('one', { model, tools: [] });

    await new Promise(resolve => setImmediate(resolve));

    events.emit('open');
    events.emit('message', Buffer.from('{"setupComplete":{}}'));

    await promise;

    return JSON.parse(socket.send.firstCall.args[0] as string).setup;
  }
  it('keeps native search when default function availability is empty', async () => {
    const promise = provider.openConnectionIfNotExists('one');

    await new Promise(resolve => setImmediate(resolve));

    events.emit('open');
    events.emit('message', Buffer.from('{"setupComplete":{}}'));

    await promise;

    const setup = JSON.parse(socket.send.firstCall.args[0] as string).setup;

    expect(setup.tools).to.deep.equal([{ googleSearch: {} }]);
  });

  const models = [
    'gemini-4-live', 'gemini-3.8-live', 'gemini-3.8-live-extended-thinking',
  ];

  it('discovers only the configured Gemini route in Google-only and Vertex-only voice catalogs', () => {
    const vertex = new VertexRealtimeProvider(...dependencies);
    const factory = new SpeechProviderFactory([], [], [], [provider, vertex], []);
    const catalog = new VoiceModelCatalogService(factory, [new OpenAILiveProvider(config)]);
    const configuredIds = () => catalog.list().filter(model => model.availability.configured).map(model => model.id);

    expect(configuredIds()).to.deep.equal(models.map(id => `google:${id}`));
    expect(vertex.getProviderInfo().enabled).to.be.false;

    config.getOptionalString.withArgs('ai.llm.providers.google.apiKey').returns(' ');
    config.getOptionalBoolean.withArgs('ai.speech.providers.vertex.enabled').returns(true);
    config.getOptionalString.withArgs('ai.vertex.project').returns('test-project');
    config.getOptionalString.withArgs('ai.vertex.location').returns('us');

    expect(configuredIds()).to.deep.equal(['vertex:gemini-3.8-live']);
    expect(provider.getProviderInfo().enabled).to.be.false;
  });

  for (const model of [undefined, ...models]) {
    it(`serializes supported setup without substituting ${model ?? 'the default'}`, async () => {
      const setup = await open(model);

      const selected = model ?? 'gemini-4-live';

      expect(setup.model).to.equal(`models/${selected}`);
      expect(responses.args.find(([payload]) => payload.data.type === 'realtime.model')?.[0].data.model).to.equal(selected);
      expect(setup.generationConfig.thinkingConfig).to.deep.equal(
        model === 'gemini-3.8-live-extended-thinking' ? { thinkingLevel: 'LOW' } : undefined,
      );
      expect(setup.generationConfig.responseModalities).to.deep.equal(['AUDIO']);
      expect(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).to.equal('Aoede');
      expect(setup.tools).to.deep.equal([]);
      expect(setup.inputAudioTranscription).to.deep.equal({});
      expect(setup.outputAudioTranscription).to.deep.equal({});
      expect(setup.sessionResumption).not.to.have.property('transparent');
    });
  }

  it('uses the advertised model on the wire when the client leaves its selection blank', async () => {
    const setup = await open('   ');
    expect(setup.model).to.equal(`models/${provider.getProviderInfo().defaultModel}`);
  });

  it('exposes only bare model IDs in discovery and the default', () => {
    const info = provider.getProviderInfo();

    expect(info.defaultModel).to.equal('gemini-4-live');
    expect(info.models.map(model => model.id)).to.have.members(models);
  });
  it('rejects unknown models, invalid voices, and unconfigured input before connecting', async () => {
    for (const config of [
      { model: 'unknown' },
      { model: 'gemini-3.1-flash-live-preview' },
      { model: 'gemini-2.5-flash-native-audio-preview-12-2025' },
      { model: 'models/gemini-4-live' },
      { voice: 'not-a-voice' }
    ]) {
      try {
        await provider.openConnectionIfNotExists('one', config);

        expect.fail('Expected rejection');
      } catch (error) { expect(error).to.have.property('statusCode', 400); }
    }

    try {
      await provider.sendText('hello', 'one');

      expect.fail('Expected rejection');
    } catch (error) { expect(error).to.be.instanceOf(Error); }

    sinon.assert.notCalled(provider.socketFactory as sinon.SinonStub);
  });
  it('does not dispatch the remaining tool from an old envelope after the call has been replaced', async () => {
    tools.resolveForUser.resolves([{ name: 'lookup' }]);
    tools.getSchemasForFunctionNames.withArgs(['lookup']).returns([{ name: 'lookup', description: 'Look up a value.' }]);
    await open();

    let complete!: () => void;
    sandbox.stub(RealtimeTranscriptSession.prototype, 'finishTurn').returns(new Promise<void>(resolve => { complete = resolve; }));
    const pending = provider.handleIncomingMessage(JSON.stringify({
      serverContent: { turnComplete: true }, toolCall: { functionCalls: [{ id: 'old-call', name: 'lookup', args: {} }] },
    }), 'one');

    provider.closeConnection('one');
    await open();
    complete();
    await pending;

    sinon.assert.notCalled(executor.execute);
  });

  it('preserves PCM bytes and declared 24 kHz rate, and supports realtime text', async () => {
    await open();
    await provider.sendAudio(new Uint8Array([1, 2, 3, 4]), 'one');

    expect(JSON.parse(socket.send.lastCall.args[0] as string)).to.deep.equal({ realtimeInput: { audio: { data: 'AQIDBA==', mimeType: 'audio/pcm;rate=24000' } } });

    await provider.sendText('hello', 'one');

    expect(JSON.parse(socket.send.lastCall.args[0] as string)).to.deep.equal({ realtimeInput: { text: 'hello' } });
  });
  it('deduplicates pending opens and dispatches content even with leading metadata', async () => {
    const first = provider.openConnectionIfNotExists('one', { tools: [] });
    const second = provider.openConnectionIfNotExists('one', { tools: [] });

    await new Promise(resolve => setImmediate(resolve));

    events.emit('open');
    events.emit('message', Buffer.from('{"setupComplete":{}}'));

    await Promise.all([first, second]);

    sinon.assert.calledOnce(provider.socketFactory as sinon.SinonStub);

    await provider.handleIncomingMessage(
      JSON.stringify({ usageMetadata: {}, serverContent: { outputTranscription: { text: 'Hello' }, turnComplete: true } }),
      'one'
    );

    expect(responses.args.some(args => args[0].data.delta === 'Hello')).to.equal(true);
    expect(responses.args.filter(args => args[0].data.type === 'session.created')).to.have.lengthOf(1);
  });

  it('sanitizes malformed fallback input and closes its session', async () => {
    await open();

    const errors = sandbox.stub();
    provider.onError(errors);

    await provider.handleIncomingMessage(Buffer.from('private malformed payload'), 'one');

    sinon.assert.calledOnce(socket.terminate);
    expect(errors.firstCall.args[0].error.code).to.equal('realtime_invalid_provider_event');
    expect(JSON.stringify(errors.args)).not.to.contain('private');
  });

  it('does not open a socket after closing during authorization', async () => {
    let authorize!: (value: { name: string }[]) => void;
    tools.resolveForUser.returns(new Promise(resolve => { authorize = resolve; }));
    const opening = provider.openConnectionIfNotExists('one', { tools: [] });
    const rejected = opening.catch(error => error);
    provider.closeConnection('one');
    authorize([]);

    expect(await rejected).to.be.instanceOf(Error);

    sinon.assert.notCalled(provider.socketFactory as sinon.SinonStub);
  });

  it('does not revive a closed authorization when the same connection opens again', async () => {
    let authorizeOld!: (value: { name: string }[]) => void;
    tools.resolveForUser.onFirstCall().returns(new Promise(resolve => { authorizeOld = resolve; }));
    const old = provider.openConnectionIfNotExists('one', { tools: [] });
    const rejected = old.catch(error => error);
    provider.closeConnection('one');
    const current = provider.openConnectionIfNotExists('one', { tools: [] });
    authorizeOld([]);

    expect(await rejected).to.be.instanceOf(Error);
    await new Promise(resolve => setImmediate(resolve));

    events.emit('open');
    events.emit('message', Buffer.from('{"setupComplete":{}}'));

    await current;

    sinon.assert.calledOnce(provider.socketFactory as sinon.SinonStub);
  });

  for (const [model, behavior] of [
    ['gemini-4-live', 'BLOCKING'],
    ['gemini-3.8-live', 'BLOCKING'],
    ['gemini-3.8-live-extended-thinking', 'NON_BLOCKING'],
  ] as const) {
    it(`uses supported function behavior on ${model}`, async () => {
      tools.resolveForUser.resolves([{ name: 'lookup' }]);
      tools.getSchemasForFunctionNames.withArgs(['lookup']).returns([{ name: 'lookup', description: 'Look up data' }]);

      const setup = await open(model);
      const [declaration] = setup.tools[0].functionDeclarations;

      expect(declaration.name).to.equal('lookup');
      expect(declaration.parametersJsonSchema).to.deep.equal({ type: 'object', properties: {} });
      expect(declaration.behavior).to.equal(behavior);
      expect(declaration).not.to.have.property('parameters');
    });
  }

  describe('authenticated tool approvals', () => {
    const call = { id: 'math-1', name: 'calculate', args: { left: 17, right: 23 } };
    const receive = (event: object) => provider.handleIncomingMessage(JSON.stringify(event), 'one');
    const propose = () => receive({ toolCall: { functionCalls: [call] } });
    const completedResponses = () => socket.send.getCalls().map(send => JSON.parse(send.args[0] as string))
      .flatMap(frame => frame.toolResponse?.functionResponses ?? []);
    const approvalId = () => responses.args.map(([payload]) => payload.data.contentItem?.pendingApproval?.approvalRequestId).find(Boolean) as string;

    beforeEach(async () => {
      tools.resolveForUser.resolves([{ name: call.name }, { name: 'lookup' }]);
      tools.getSchemasForFunctionNames.withArgs([call.name, 'lookup']).returns([{
        name: call.name,
        description: 'Multiply two values.',
        parameters: {
          type: 'object',
          properties: { left: { type: 'number' }, right: { type: 'number' } },
          required: ['left', 'right'],
          additionalProperties: false,
        },
      }, { name: 'lookup', description: 'Look up a value.' }]);
      config.getOptional.withArgs('toolApprovals.functions.calculate').returns({ mode: 'always', summary: 'Approve calculation' });
      executor.execute.resolves({ result: 391 });
      await open('gemini-4-live');
    });

    it('carries the authorized selection only for an offered explicit-only function', async () => {
      const lookup = new SpecTool({
        id: 'directory', description: 'Directory', requiresExplicitSelection: true,
        functions: [{ schema: { name: 'lookup', description: 'Look up a value.' }, handler: () => 'result' }],
      });
      tools.findToolForFunction.withArgs('lookup').returns(lookup);
      await receive({ toolCall: { functionCalls: [{ id: 'ignored', name: 'not_offered', args: {} },
        { id: 'selected', name: 'lookup', args: {} }] } });
      sinon.assert.calledOnce(executor.execute);
      expect(executor.execute.firstCall.args[0].context.selectedFunctionNames).to.deep.equal(['lookup']);
    });

    it('waits for an owner decision, retains the original call ID and arguments, and executes only once', async () => {
      const first = propose();
      const duplicate = propose();
      const id = approvalId();
      expect(id).to.be.a('string');
      await receive({ serverContent: { inputTranscription: { text: 'Yes, do it', finished: true } } });
      await rejects(provider.submitToolApprovalDecision('one', { approvalRequestId: id, decision: 'approve', userId: 'other', source: 'ui' }), /not found/);
      await rejects(provider.submitToolApprovalDecision('one', { approvalRequestId: id, decision: 'approve', userId: 'owner', source: 'model' }), /authenticated decision/);
      expect(completedResponses()).to.be.empty;
      sinon.assert.notCalled(executor.execute);

      const decision = { approvalRequestId: id, decision: 'approve', userId: 'owner', conversationId: 'conversation', source: 'ui' } as const;
      await Promise.all([provider.submitToolApprovalDecision('one', decision), provider.submitToolApprovalDecision('one', decision)]);
      await Promise.all([first, duplicate]);
      await rejects(provider.submitToolApprovalDecision('one', { ...decision, decision: 'reject' }), /different decision/);

      sinon.assert.calledOnce(executor.execute);
      expect(executor.execute.firstCall.args[0]).to.deep.include({ toolName: call.name, toolArguments: call.args, providerToolCallId: call.id });
      expect(executor.execute.firstCall.args[0].context.selectedFunctionNames).to.be.undefined;
      expect(completedResponses()).to.deep.equal([{ id: call.id, name: call.name, response: { output: '{"result":391}' } }]);
      expect(responses.args.map(([payload]) => payload.data.contentItem?.status).filter(Boolean))
        .to.deep.equal(['requires_approval', 'executing', 'completed']);
    });

    it('returns a recoverable schema error before approval and executes a corrected call only after approval', async () => {
      for (const [index, args] of [
        { multiplier: 17, multiplicand: 23 },
        { left: '17', right: 23 },
        { left: 17, right: 23, ignored: 'extra' },
      ].entries()) {
        await receive({ toolCall: { functionCalls: [{ ...call, id: `malformed-${index}`, args }] } });
        expect(completedResponses().at(-1).response.error).to.include('Invalid tool arguments');
      }

      expect(approvalId()).to.be.undefined;
      sinon.assert.notCalled(executor.execute);
      const corrected = propose();
      const id = approvalId();
      expect(id).to.be.a('string');
      sinon.assert.notCalled(executor.execute);

      await provider.submitToolApprovalDecision('one', { approvalRequestId: id, decision: 'approve', userId: 'owner', source: 'ui' });
      await corrected;

      sinon.assert.calledOnce(executor.execute);
      expect(executor.execute.firstCall.args[0]).to.deep.include({ toolArguments: call.args, providerToolCallId: call.id });
      expect(completedResponses().at(-1)).to.deep.equal({ id: call.id, name: call.name, response: { output: '{"result":391}' } });
    });

    it('settles the tool without invoking it if an approval card cannot be displayed', async () => {
      sandbox.stub(RealtimeTranscriptSession.prototype, 'projectToolInvocation').throws(new Error('Unavailable'));
      await propose();

      expect(approvalId()).to.be.undefined;
      expect(completedResponses()[0].response).to.have.property('error');
      sinon.assert.notCalled(executor.execute);
    });

    it('does not admit a second function from a pending batch after disconnect', async () => {
      const batch = receive({ toolCall: { functionCalls: [call, { id: 'second', name: 'lookup', args: {} }] } });
      expect(approvalId()).to.be.a('string');
      provider.closeConnection('one');
      await batch;

      sinon.assert.notCalled(executor.execute);
      expect(completedResponses()).to.be.empty;
    });

    it('revokes a mixed-envelope approval before transcript persistence while keeping captions in arrival order', async () => {
      let startSave!: () => void;
      let releaseSave!: () => void;
      const saving = new Promise<void>(resolve => { startSave = resolve; });
      const gate = new Promise<void>(resolve => { releaseSave = resolve; });
      messages.saveMessage.callsFake(async message => {
        if (message.content.some(item => item.type === 'text')) {
          startSave();
          await gate;
        }
        return { ...message, id: 'saved' } as never;
      });

      const pending = propose();
      const id = approvalId();
      const mixed = receive({
        serverContent: { outputTranscription: { text: 'First' }, turnComplete: true },
        toolCallCancellation: { ids: [call.id] },
      });
      const next = receive({ serverContent: { outputTranscription: { text: 'Second' } } });

      try {
        await saving;
        const captions = responses.args.map(([event]) => event.data).filter(data => data.type === 'response.output_audio_transcript.delta');
        expect(captions.map(data => data.delta)).to.deep.equal(['First', 'Second']);
        await rejects(provider.submitToolApprovalDecision('one', {
          approvalRequestId: id, decision: 'approve', userId: 'owner', source: 'ui',
        }), /not found/);
        sinon.assert.notCalled(executor.execute);
      } finally {
        releaseSave();
        await Promise.all([mixed, next, pending]);
      }
      expect(completedResponses()).to.be.empty;
    });

    it('returns one rejection to the waiting function without calling it', async () => {
      const pending = propose();
      await provider.submitToolApprovalDecision('one', { approvalRequestId: approvalId(), decision: 'reject', userId: 'owner', source: 'ui' });
      await pending;

      expect(JSON.parse(completedResponses()[0].response.output).status).to.equal('rejected');
      sinon.assert.notCalled(executor.execute);
    });

    for (const end of ['provider cancellation', 'disconnect'] as const) {
      it(`ignores late approval after ${end}`, async () => {
        const pending = propose();
        const id = approvalId();
        if (end === 'disconnect') provider.closeConnection('one');
        else await receive({ toolCallCancellation: { ids: [call.id] } });
        await pending;

        await rejects(provider.submitToolApprovalDecision('one', { approvalRequestId: id, decision: 'approve', userId: 'owner', source: 'ui' }));
        expect(completedResponses()).to.be.empty;
        sinon.assert.notCalled(executor.execute);
      });
    }

    it('fails closed when actual arguments require a durable Run checkpoint', async () => {
      tools.getApprovalPolicyForFunction.withArgs(call.name).returns({ mode: 'allow', mandatoryWhen: args => !!args });
      await propose();

      expect(approvalId()).to.be.undefined;
      expect(completedResponses()[0].response).to.have.property('error');
      sinon.assert.notCalled(executor.execute);
    });
  });

  it('publishes both spoken segments and finishes an extended thinking interaction only at IDLE', async () => {
    await open('gemini-3.8-live-extended-thinking');

    const receiveContent = (serverContent: object) => provider.handleIncomingMessage(JSON.stringify({ serverContent }), 'one');
    await receiveContent({ outputTranscription: { text: 'Checking. ' }, generationComplete: true });
    await receiveContent({ turnComplete: true, interactionStatus: InteractionStatus.IN_PROGRESS });

    const emitted = (type: string) => responses.args.map(([event]) => event.data).filter(event => event.type === type);
    expect(emitted('response.done')).to.be.empty;
    expect(emitted('conversation.message.persisted')).to.be.empty;

    await receiveContent({ outputTranscription: { text: 'It is ready.' }, generationComplete: true });
    await receiveContent({ turnComplete: true, interactionStatus: InteractionStatus.IDLE });

    expect(emitted('response.done')).to.have.length(1);
    expect(emitted('conversation.message.persisted').map(event => event.message.content[0].text))
      .to.deep.equal(['Checking. It is ready.']);
  });

  it('advertises only authorized functions and excludes mandatory approval tools', async () => {
    tools.resolveForUser.resolves([{ name: 'gmail_search' }, { name: 'gmail_send' }]);
    tools.getApprovalPolicyForFunction.withArgs('gmail_send').returns({ mandatory: true } as never);
    tools.getSchemasForFunctionNames.withArgs(['gmail_search']).returns([{ name: 'gmail_search', description: 'Search' }]);

    const setup = await open();

    expect(setup.tools[0].functionDeclarations.map((item: { name: string }) => item.name)).to.deep.equal(['gmail_search']);
    sinon.assert.calledWith(tools.resolveForUser, 'owner', []);
    sinon.assert.notCalled(tools.getSchemasForReferences);
  });

  for (const name of ['propose_delegation', 'propose_routine']) {
    it('rejects a hidden ' + name + ' even when the provider invents a function call', async () => {
      tools.resolveForUser.resolves([{ name: 'find_work' }, { name }]);
      tools.getApprovalPolicyForFunction.withArgs(name).returns({ mode: 'always', mandatory: true });
      tools.getSchemasForFunctionNames.withArgs(['find_work']).returns([{ name: 'find_work', description: 'Lookup' }]);

      const setup = await open();
      expect(setup.tools[0].functionDeclarations.map((item: { name: string }) => item.name)).to.deep.equal(['find_work']);
      await provider.handleIncomingMessage(JSON.stringify({
        toolCall: { functionCalls: [{ name, args: {}, id: 'unexpected' }] },
      }), 'one');

      sinon.assert.notCalled(executor.execute);
      expect(responses.args.some(([event]) => event.data.contentItem?.pendingApproval)).to.equal(false);
      const result = JSON.parse(socket.send.lastCall.args[0] as string).toolResponse.functionResponses[0];
      expect(result.id).to.equal('unexpected');
      expect(result.response).to.have.property('error');
    });
  }

  it('decodes fragmented and ArrayBuffer fallback events', async () => {
    await open();

    const content = JSON.stringify({ serverContent: { outputTranscription: { text: 'decoded' } } });

    await provider.handleIncomingMessage([Buffer.from(content.slice(0, 10)), Buffer.from(content.slice(10))], 'one');
    await provider.handleIncomingMessage(new TextEncoder().encode(content).buffer, 'one');

    expect(responses.args.filter(args => args[0].data.type === 'conversation.entry.delta' && args[0].data.delta === 'decoded')).to.have.length(2);
  });
});
