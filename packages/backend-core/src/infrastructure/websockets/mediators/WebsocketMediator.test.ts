import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { WinstonLoggerService } from '../../../core/infrastructure/services/logging/WinstonLoggerService.js';
import sinon from 'sinon';
import { WebSocketMediator } from './WebsocketMediator.js';
import { WebSocketMessageRouter } from '../routing/WebSocketMessageRouter.js';
import { WebSocketConnectionContextStore } from '../store/WebSocketConnectionContextStore.js';
import { ConversationAppServiceImpl } from '../../../core/application/services/conversations/ConversationAppServiceImpl.js';
import { ConversationContextGuard } from '../../../core/application/services/projects/ConversationContextGuard.js';
import type { RealtimeTranslationProvider } from '../../../core/domain/ports/speech/RealtimeTranslationProvider.js';
import type { RealtimeProvider } from '../../../core/domain/ports/speech/RealtimeProvider.js';
import type { SocketWrapper } from '../../../shared/types/SocketWrapper.js';

describe('Realtime conversation context admission', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  function fixture(platform = 'fixture') {
    const guard = sandbox.createStubInstance(ConversationContextGuard);
    const release = sandbox.stub().resolves();
    const abandon = sandbox.stub();
    guard.hold.resolves({ release, abandon });
    const closeProvider = sandbox.stub();
    const provider: RealtimeProvider = {
      id: platform, on: () => undefined, onResponse: () => undefined, onError: () => undefined,
      getModels: () => [], getVoices: () => [], getProviderInfo: () => { throw new Error('Not used'); },
      openConnectionIfNotExists: async () => { throw new Error('Not used'); },
      sendText: async () => undefined, sendAudio: async () => undefined, closeConnection: closeProvider,
    };
    const store = new WebSocketConnectionContextStore();
    const mediator = new WebSocketMediator(
      { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
      [provider], [], sandbox.createStubInstance(WebSocketMessageRouter),
      sandbox.createStubInstance(ConversationAppServiceImpl), store, undefined, guard,
    );
    let disconnected: (() => void) | undefined;
    const close = sandbox.stub();
    const socket: SocketWrapper = {
      connectionId: 'connection', conversationId: 'chat', userId: 'owner', route: 'realtime', platform,
      send: () => undefined, close, on: (event, callback) => { if (event === 'close') disconnected = callback; },
    };
    return { guard, release, abandon, closeProvider, store, mediator, socket, close, disconnect: () => disconnected?.() };
  }

  it('releases an acquired fence if the socket closed while admission was pending', async () => {
    const f = fixture();
    let admit!: (lease: Awaited<ReturnType<ConversationContextGuard["hold"]>>) => void;
    f.guard.hold.returns(new Promise(resolve => { admit = resolve; }));
    const opening = f.mediator.storeSocketConnection(f.socket);
    f.disconnect();
    admit({ release: f.release, abandon: f.abandon });

    await assert.rejects(opening, /closed during context admission/);
    sinon.assert.calledOnce(f.release);
    assert.equal(f.store.get('connection'), undefined);
  });

  it('closes retained provider context before releasing the move fence', async () => {
    const f = fixture();
    await f.mediator.storeSocketConnection(f.socket);
    assert(f.store.get('connection'));
    await f.mediator.closeConnection('connection', 'fixture');

    sinon.assert.callOrder(f.closeProvider, f.release);
    assert.equal(f.store.get('connection'), undefined);
  });

  it('closes the socket on lost authority even when provider teardown throws', async () => {
    const f = fixture();
    await f.mediator.storeSocketConnection(f.socket);
    f.closeProvider.throws(new Error('Provider teardown failed'));

    assert.throws(() => f.guard.hold.firstCall.args[3](), /Provider teardown failed/);
    sinon.assert.calledOnceWithExactly(f.close, 1011, 'Conversation context lease ended. Reconnect to continue.');
  });
  it('abandons renewal when normal provider teardown fails', async () => {
    const f = fixture();
    await f.mediator.storeSocketConnection(f.socket);
    f.closeProvider.throws(new Error('Provider teardown failed'));

    await assert.rejects(f.mediator.closeConnection('connection', 'fixture'), /Provider teardown failed/);

    assert.equal(f.socket.abortSignal?.aborted, true);
    assert.equal(f.store.get('connection'), undefined);
    sinon.assert.calledOnce(f.abandon);
    sinon.assert.notCalled(f.release);
  });

  it('cancels pending setup and rejects queued frames as soon as authority is lost', async () => {
    const f = fixture();
    await f.mediator.storeSocketConnection(f.socket);
    f.closeProvider.callsFake(() => assert.equal(f.socket.abortSignal?.aborted, true));

    f.guard.hold.firstCall.args[3]();

    await assert.rejects(f.mediator.receiveMessageFromClient(Buffer.from('queued'), f.socket), /aborted/);
    assert.equal(f.store.get('connection'), undefined);
    sinon.assert.calledOnce(f.closeProvider);
  });

  it('tears down the default OpenAI provider when the socket omitted its platform', async () => {
    const f = fixture('openai');
    f.socket.platform = undefined;
    await f.mediator.storeSocketConnection(f.socket);
    assert.equal(f.socket.platform, 'openai');

    f.guard.hold.firstCall.args[3]();
    sinon.assert.calledOnce(f.closeProvider);
    await f.mediator.closeConnection('connection', f.socket.platform);
    sinon.assert.calledTwice(f.closeProvider);
    sinon.assert.calledOnce(f.release);
  });

});

describe('translation connection lifetime', () => {
  it('cancels provider setup immediately on disconnect and closes the translation provider once', async () => {
    const upstream = { id: 'google', on: sinon.stub(), closeConnection: sinon.stub() };
    const store = new WebSocketConnectionContextStore();
    const mediator = new WebSocketMediator(sinon.createStubInstance(WinstonLoggerService), [], [upstream as unknown as RealtimeTranslationProvider],
      sinon.createStubInstance(WebSocketMessageRouter), sinon.createStubInstance(ConversationAppServiceImpl), store);
    const events = new EventEmitter();
    const socket: SocketWrapper = {
      connectionId: 'translator', platform: 'google', userId: 'user', route: 'realtime/translations',
      on: events.on.bind(events), send: sinon.stub(), close: sinon.stub(),
    };

    await mediator.storeSocketConnection(socket);
    events.emit('close');
    assert.equal(socket.abortSignal?.aborted, true);
    sinon.assert.calledOnceWithExactly(upstream.closeConnection, socket.connectionId);

    await mediator.closeConnection(socket.connectionId, socket.platform);
    assert.equal(store.get(socket.connectionId), undefined);
    sinon.assert.calledOnce(upstream.closeConnection);
  });
});

describe('voice event delivery failures', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  for (const event of ['response', 'error']) {
    it(`contains a failed ${event} send and preserves subsequent protocol payloads`, async () => {
      const provider = new EventEmitter();
      const logger = sandbox.createStubInstance(WinstonLoggerService);
      const store = new WebSocketConnectionContextStore();
      const send = sandbox.stub();
      send.onFirstCall().throws(new Error('private transport details'));
      const socket: SocketWrapper = {
        connectionId: 'voice-1', userId: 'user-1', route: 'realtime',
        send, on: () => undefined, close: () => undefined,
      };
      const mediator = new WebSocketMediator(logger, [provider as unknown as RealtimeProvider], [],
        sandbox.createStubInstance(WebSocketMessageRouter),
        sandbox.createStubInstance(ConversationAppServiceImpl), store);
      await mediator.storeSocketConnection(socket);
      const payload = event === 'response'
        ? { connectionId: 'voice-1', data: { type: 'audio', data: 'sample' } }
        : { connectionId: 'voice-1', error: { message: 'provider unavailable' } };

      provider.emit(event, payload);
      await new Promise(resolve => setImmediate(resolve));
      sinon.assert.calledOnceWithExactly(logger.warn,
        `Failed to deliver voice ${event} for connectionId: voice-1`);
      provider.emit(event, payload);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(send.callCount, 2);
      assert.equal(store.get('voice-1')?.socket, socket);
      assert.deepEqual(JSON.parse(send.secondCall.args[0]), event === 'response'
        ? { type: 'audio', data: 'sample' }
        : { type: 'error', data: { message: 'provider unavailable' } });
    });
  }
});
