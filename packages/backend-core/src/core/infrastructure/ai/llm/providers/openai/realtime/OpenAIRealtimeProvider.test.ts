import { expect } from 'chai';
import EventEmitter from 'events';
import sinon from 'sinon';
import assert from 'node:assert/strict';
import type WebSocket from 'ws';
import { AppError } from '../../../../../../../shared/types/errorTypes.js';
import {
  DEFAULT_OPENAI_REALTIME_MODEL,
  DEFAULT_OPENAI_REALTIME_TRANSCRIPTION_MODEL,
  openaiRealtimeModels,
} from './OpenAIRealtimeConfig.js';
import { OpenAIRealtimeProvider } from './OpenAIRealtimeProvider.js';

function createProviderWithoutDependencies(): OpenAIRealtimeProvider {
  const provider = Object.create(OpenAIRealtimeProvider.prototype) as OpenAIRealtimeProvider;
  Reflect.set(provider, 'id', 'openai');
  Reflect.set(provider, 'DEFAULT_VOICE', 'marin');
  Reflect.set(provider, 'toolRegistry', {
    getAllSchemas: () => [],
    resolveForUser: async () => [],
    getApprovalPolicyForFunction: () => undefined,
    findToolForFunction: () => undefined,
    getSchemasForReferences: () => [],
  });
  Reflect.set(provider, 'configService', {
    getString: () => 'test-api-key',
  });
  Reflect.set(provider, 'promptTemplates', {
    defaultSystemMessage: 'test system prompt',
    memoryMessagePrefix: 'test memory prefix',
  });
  Reflect.set(provider, 'loggerService', {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  });
  Reflect.set(provider, 'wsMap', new Map());
  Reflect.set(provider, 'pendingConnections', new Map());
  Reflect.set(provider, 'connectionContextService', { getUserId: () => 'user-1', getConversationId: () => undefined });
  Reflect.set(provider, 'conversationHistorySender', { send: () => [] });
  Reflect.set(provider, 'eventHandlerRegistry', {
    registerProviderHistoryReplayItems: () => undefined,
    clearConnection: () => undefined,
    configureToolSelection: () => undefined,
  });
  Reflect.set(provider, 'eventDispatcher', { dispatch: async () => undefined });

  return provider;
}

describe('OpenAIRealtimeProvider model configuration', () => {
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('rejects premature closure with an Error and allows a fresh connection', async () => {
    const provider = createProviderWithoutDependencies();
    const socket = new EventEmitter();
    Reflect.set(socket, 'send', sandbox.stub());
    Reflect.set(provider, 'createWebSocket', () => socket as unknown as WebSocket);
    const clear = sandbox.spy(Reflect.get(provider, 'eventHandlerRegistry'), 'clearConnection');
    const connection = provider.openConnectionIfNotExists('closed-before-ready');
    const rejected = assert.rejects(connection, { name: 'Error', message: 'WebSocket closed' });
    await new Promise<void>(resolve => setImmediate(resolve));
    socket.emit('open');
    socket.emit('close');
    await rejected;
    sinon.assert.calledOnceWithExactly(clear, 'closed-before-ready');
    const retry = provider.openConnectionIfNotExists('closed-before-ready');
    await new Promise<void>(resolve => setImmediate(resolve));
    socket.emit('open');
    socket.emit('message', Buffer.from(JSON.stringify({ type: 'session.created' })));
    assert.equal(await retry, socket);
  });

  it('advertises only the supported conversational realtime models', () => {
    const provider = createProviderWithoutDependencies();

    expect(provider.getModels()).to.deep.equal([
      { id: 'gpt-realtime-2.1', displayName: 'GPT-Realtime-2.1' },
    ]);
    expect(provider.getProviderInfo().defaultModel).to.equal('gpt-realtime-2.1');
    expect(DEFAULT_OPENAI_REALTIME_TRANSCRIPTION_MODEL).to.equal('gpt-realtime-whisper');
  });

  it('returns model metadata copies that cannot mutate the catalog', () => {
    const provider = createProviderWithoutDependencies();
    const models = provider.getModels();
    models[0].displayName = 'Changed';

    expect(openaiRealtimeModels[0].displayName).to.equal('GPT-Realtime-2.1');
  });

  it('rejects unsupported models before making an upstream request', async () => {
    const provider = createProviderWithoutDependencies();
    const fetchStub = sandbox.stub(globalThis, 'fetch');

    try {
      await provider.createRealtimeSession({ model: 'gpt-realtime-mini' });

      expect.fail('Expected createRealtimeSession to reject');
    } catch (error) {
      expect(error).to.be.instanceOf(AppError);
      expect((error as AppError).code).to.equal('invalid_realtime_model');
    }

    expect(fetchStub.called).to.equal(false);
  });

  for (const model of ['gpt-realtime-1.5', 'gpt-realtime-2']) {
    it(`rejects retired ${model} on every connection and token path`, async () => {
      const provider = createProviderWithoutDependencies();
      const fetchStub = sandbox.stub(globalThis, 'fetch');
      const socketStub = sandbox.stub();
      Reflect.set(provider, 'createWebSocket', socketStub);
      const config = { model: ` ${model} ` };
      const requests = [
        () => provider.createRealtimeSession(config),
        () => provider.generateEphemeralSessionToken(config),
        () => provider.handleWebRtcOffer('offer-sdp', config),
        () => provider.openConnectionIfNotExists('retired-model', config),
      ];

      for (const request of requests) {
        try {
          await request();

          expect.fail('Expected retired model to reject');
        } catch (error) {
          expect(error).to.be.instanceOf(AppError);
          expect((error as AppError).code).to.equal('invalid_realtime_model');
          expect((error as AppError).details).to.deep.equal({ provider: 'openai', model });
        }
      }

      expect(fetchStub.called).to.equal(false);
      expect(socketStub.called).to.equal(false);
    });

    it(`rejects retired ${model} even when the connection already exists`, async () => {
      const provider = createProviderWithoutDependencies();
      Reflect.set(provider, 'wsMap', new Map([['existing', {}]]));

      try {
        await provider.openConnectionIfNotExists('existing', { model });

        expect.fail('Expected retired model to reject');
      } catch (error) {
        expect(error).to.be.instanceOf(AppError);
        expect((error as AppError).code).to.equal('invalid_realtime_model');
      }
    });
  }

  it('uses GPT-Realtime-2.1 when creating a session without an explicit model', async () => {
    const provider = createProviderWithoutDependencies();
    const fetchStub = sandbox.stub(globalThis, 'fetch').resolves(new Response(JSON.stringify({ value: 'secret' })));

    const secret = await provider.createRealtimeSession();

    expect(secret).to.equal('secret');
    const request = fetchStub.firstCall.args[1] as RequestInit;
    const body = JSON.parse(request.body as string);

    expect(body.session.model).to.equal(DEFAULT_OPENAI_REALTIME_MODEL);
    expect(body.session.audio.output.voice).to.equal('marin');
    expect(body.session).not.to.have.property('voice');
  });

  it('uses text output without audio configuration for text-only client secrets', async () => {
    const provider = createProviderWithoutDependencies();
    const fetchStub = sandbox.stub(globalThis, 'fetch').resolves(Response.json({ value: 'secret' }));

    await provider.createRealtimeSession({ useAudio: false });

    const body = JSON.parse(fetchStub.firstCall.args[1]!.body as string);

    expect(body.session.output_modalities).to.deep.equal(['text']);
    expect(body.session).not.to.have.property('audio');
  });

  for (const method of ['createRealtimeSession', 'generateEphemeralSessionToken'] as const) {
    it(`omits account-bound and mandatory tools from ${method} bootstrap`, async () => {
      const provider = createProviderWithoutDependencies();
      const privateTools = ['gmail_read_message', 'find_work', 'get_briefing', 'use_routine', 'control_tracking'];
      const schemas = ['calculator', ...privateTools, 'gmail_send', 'propose_delegation', 'propose_routine'].map(name => ({
        name, description: name, parameters: { type: 'object', properties: {} },
      }));
      Reflect.set(provider, 'toolRegistry', {
        getAllSchemas: () => schemas,
        getApprovalPolicyForFunction: (name: string) =>
          ['gmail_send', 'propose_delegation', 'propose_routine', 'control_tracking'].includes(name) ? { mandatory: true } : undefined,
        findToolForFunction: (name: string) => privateTools.includes(name) ? { isAvailableForUser: () => true } : undefined,
      });
      const fetchStub = sandbox.stub(globalThis, 'fetch').resolves(Response.json({
        value: 'secret', client_secret: { value: 'secret' },
      }));

      await provider[method]();

      const body = JSON.parse(fetchStub.firstCall.args[1]!.body as string);
      const tools = method === 'createRealtimeSession' ? body.session.tools : body.tools;

      expect(tools.map((tool: { name: string }) => tool.name))
        .to.deep.equal(['calculator', 'submit_tool_approval_decision']);
    });
  }

  for (const response of [
    { name: 'provider rejection', status: 401, body: '{"error":{"message":"private-upstream-detail"}}' },
    { name: 'invalid JSON', status: 200, body: 'not-json' },
    { name: 'missing secret', status: 200, body: '{}' },
    { name: 'blank secret', status: 200, body: '{"value":" "}' },
  ]) {
    it(`rejects ${response.name} instead of returning an empty successful token`, async () => {
      const provider = createProviderWithoutDependencies();
      sandbox.stub(globalThis, 'fetch').resolves(new Response(response.body, { status: response.status }));

      try {
        await provider.createRealtimeSession();

        expect.fail('Expected invalid bootstrap response to reject');
      } catch (error) {
        expect(error).to.be.instanceOf(AppError);
        expect((error as AppError).statusCode).to.equal(502);
        expect(JSON.stringify((error as AppError).toJSON())).not.to.include('private-upstream-detail');
      }
    });
  }

  for (const response of [
    { name: 'upstream SDP error', status: 429, body: 'private-upstream-detail' },
    { name: 'empty SDP answer', status: 200, body: ' ' },
  ]) {
    it(`rejects an ${response.name} instead of returning a successful answer`, async () => {
      const provider = createProviderWithoutDependencies();
      sandbox.stub(provider, 'createRealtimeSession').resolves('secret');
      sandbox.stub(globalThis, 'fetch').resolves(new Response(response.body, { status: response.status }));

      try {
        await provider.handleWebRtcOffer('offer-sdp');

        expect.fail('Expected SDP failure');
      } catch (error) {
        expect(error).to.be.instanceOf(AppError);
        expect((error as AppError).statusCode).to.equal(502);
        expect(JSON.stringify((error as AppError).toJSON())).not.to.include('private-upstream-detail');
      }
    });
  }

  it('preserves an explicit supported model in ephemeral session requests', async () => {
    const provider = createProviderWithoutDependencies();
    const fetchStub = sandbox.stub(globalThis, 'fetch').resolves(
      new Response(JSON.stringify({ client_secret: { value: 'ephemeral-secret' } })),
    );

    const secret = await provider.generateEphemeralSessionToken({ model: ' gpt-realtime-2.1 ' });

    expect(secret).to.equal('ephemeral-secret');
    const request = fetchStub.firstCall.args[1] as RequestInit;
    const body = JSON.parse(request.body as string);

    expect(body.model).to.equal('gpt-realtime-2.1');
  });

  it('uses the resolved model for WebRTC calls', async () => {
    const provider = createProviderWithoutDependencies();
    sandbox.stub(provider, 'createRealtimeSession').resolves('session-secret');
    const fetchStub = sandbox.stub(globalThis, 'fetch').resolves(new Response('answer-sdp'));

    const answer = await provider.handleWebRtcOffer('offer-sdp', { model: 'gpt-realtime-2.1' });

    expect(answer).to.equal('answer-sdp');
    expect(fetchStub.firstCall.args[0]).to.equal(
      'https://api.openai.com/v1/realtime/calls?model=gpt-realtime-2.1&voice=marin',
    );
  });

  it('configures realtime Whisper for audio input transcription', async () => {
    const provider = createProviderWithoutDependencies();
    const socket = new EventEmitter();
    const send = sandbox.stub();
    Reflect.set(socket, 'send', send);
    Reflect.set(socket, 'close', sandbox.stub());
    let requestedUrl: string | undefined;
    Reflect.set(provider, 'createWebSocket', (url: string) => {
      requestedUrl = url;

      return socket as unknown as WebSocket;
    });

    const connection = provider.openConnectionIfNotExists('connection-1');

    await new Promise<void>(resolve => setImmediate(resolve));

    socket.emit('open');
    socket.emit('message', Buffer.from(JSON.stringify({ type: 'session.created' })));

    await connection;

    expect(requestedUrl).to.equal('wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1');
    const update = JSON.parse(send.firstCall.args[0]);

    expect(update.session.audio.input.transcription.model).to.equal('gpt-realtime-whisper');
  });

  it('does not add audio transcription configuration to text-only sessions', async () => {
    const provider = createProviderWithoutDependencies();
    const socket = new EventEmitter();
    const send = sandbox.stub();
    Reflect.set(socket, 'send', send);
    Reflect.set(socket, 'close', sandbox.stub());
    Reflect.set(provider, 'createWebSocket', () => socket as unknown as WebSocket);

    const connection = provider.openConnectionIfNotExists('connection-2', { useAudio: false });

    await new Promise<void>(resolve => setImmediate(resolve));

    socket.emit('open');
    socket.emit('message', Buffer.from(JSON.stringify({ type: 'session.created' })));

    await connection;

    const update = JSON.parse(send.firstCall.args[0]);

    expect(update.session).not.to.have.property('audio');
    expect(update.session).not.to.have.property('modalities');
    expect(update.session).to.deep.include({
      type: 'realtime',
      output_modalities: ['text'],
    });
  });
});
