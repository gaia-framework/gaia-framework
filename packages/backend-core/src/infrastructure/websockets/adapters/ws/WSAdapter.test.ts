import { EventEmitter } from 'node:events';
import { Server } from 'node:http';
import { expect } from 'chai';
import sinon from 'sinon';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import type { WorkspaceRunAppService } from '../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { SocketWrapper } from '../../../../shared/types/SocketWrapper.js';
import type { WebSocketAuthService } from '../../services/auth/WebSocketAuthService.js';
import { WSAdapter } from './WSAdapter.js';
import { LiveTranscriptionAppService } from '../../../../core/application/services/media/LiveTranscriptionAppService.js';
import { ConfigService } from '@gaia-framework/config';
import { VoiceSessionAppService } from '../../../../core/application/services/voice/session/VoiceSessionAppService.js';

describe('WSAdapter delegated session authority', () => {
  let server: Server;
  let logger: { warn: sinon.SinonStub; info: sinon.SinonStub; debug: sinon.SinonStub };
  let auth: { assertDelegatedSessionActive: sinon.SinonStub };
  let adapter: WSAdapter;
  let transcription: sinon.SinonStubbedInstance<LiveTranscriptionAppService>;

  beforeEach(() => {
    server = new Server();
    logger = { warn: sinon.stub(), info: sinon.stub(), debug: sinon.stub() };
    auth = { assertDelegatedSessionActive: sinon.stub().resolves() };
    transcription = sinon.createStubInstance(LiveTranscriptionAppService);
    adapter = new WSAdapter(
      server,
      logger as unknown as LoggerService,
      auth as unknown as WebSocketAuthService,
      {} as WorkspaceRunAppService,
      transcription,
      sinon.createStubInstance(ConfigService),
    );
  });

  afterEach(() => {
    const webSocketServer = Reflect.get(adapter, 'wss') as { close(): void };
    webSocketServer.close();
    (Reflect.get(adapter, 'transcriptionWss') as { close(): void }).close();
    (Reflect.get(adapter, 'liveWss') as { close(): void }).close();
    server.close();
    sinon.restore();
  });

  describe('private wheel and terminal receipt ingress', () => {
    const wheel = { runId: 'workspace', id: 'wheel', action: 'gui_scroll', success: true };
    const read = { runId: 'workspace', id: 'read', action: 'command_status', success: true,
      payload: { commandId: 'wheel', requestHash: 'wheel-hash', status: 'completed',
        response: { id: 'wheel', action: 'gui_scroll', success: true } } };
    const next = { id: 'next', action: 'gui_type', success: true, runId: 'workspace' };

    function start() {
      const ws = Object.assign(new EventEmitter(), { readyState: 1, resume() {} });
      const close = sinon.stub(), seal = sinon.stub(), handle = sinon.stub().resolves();
      const verify = sinon.stub<[], Promise<void>>().resolves();
      const socket: SocketWrapper = { ...createSocket(verify), route: 'runner', runId: 'workspace', workspacePrivateGui: true };
      Reflect.get(adapter, 'bindAuthenticatedSocket').call(adapter, ws, socket, Promise.resolve(), close,
        undefined, { seal, drain: async () => {}, handle, observe: async () => {} });
      const received: string[] = [];
      adapter.onMessage(async msg => { received.push((msg as { id: string }).id); });
      const current = sinon.stub<[boolean], boolean>().returns(true);
      const register = () => socket.expectWheelReceiptReplies!({ wheelId: 'wheel', readId: 'read', requestHash: 'wheel-hash', isCurrent: current });
      const pendingCheck = (index: number) => {
        let finish!: () => void, reject!: (err: Error) => void;
        verify.onCall(index).returns(new Promise<void>((yes, no) => { finish = yes; reject = no; }));
        return { finish, reject };
      };

      return { send: (msg: unknown) => ws.emit('message', JSON.stringify(msg), false), end: () => ws.emit('close'),
        close, handle, current, received, register, pendingCheck, verify };
    }

    it('checks the two adjacent replies independently and holds subsequent input until both settle', async () => {
      const h = start();
      try {
        h.register();
        const first = h.pendingCheck(0), second = h.pendingCheck(1);
        h.send(wheel); h.send(read); h.send(next);
        await settleAsyncWork();
        expect(h.verify.callCount).to.equal(2);
        second.finish(); await settleAsyncWork();
        expect(h.received).to.deep.equal(['read']);
        first.finish(); await settleAsyncWork();
        expect(h.received).to.deep.equal(['read', 'wheel', 'next']);
        expect(h.verify.callCount).to.equal(3);
      } finally { h.end(); }
    });

    for (const [label, message] of Object.entries({
      'unregistered invocation': { ...read, id: 'other' }, 'mixed envelope': { ...read, type: 'other' },
      'wrong workspace': { ...read, runId: 'different' },
      'other original hash': { ...read, payload: { ...read.payload, requestHash: 'elsewhere' } },
      'unresolved journal': { ...read, payload: { ...read.payload, status: 'running' } },
      'another action': { ...read, payload: { ...read.payload, response: { ...read.payload.response, action: 'gui_type' } } }
    })) {
      it('serializes a ' + label, async () => {
        const h = start();
        try {
          h.register(); const first = h.pendingCheck(0);
          h.send(wheel); h.send(message);
          await settleAsyncWork(); expect(h.verify.callCount).to.equal(1);
          first.finish(); await settleAsyncWork(); expect(h.verify.callCount).to.equal(2);
        } finally { h.end(); }
      });
    }

    it('keeps an intervening GUI command in order and disables the receipt overlap', async () => {
      const h = start();
      try {
        h.register(); const first = h.pendingCheck(0);
        h.send(wheel); h.send({ type: 'workspace.gui.control' }); h.send(read);
        await settleAsyncWork(); expect(h.verify.callCount).to.equal(1);
        first.finish(); await settleAsyncWork(); expect(h.received).to.deep.equal(['wheel', 'read']);
        sinon.assert.calledOnce(h.handle);
      } finally { h.end(); }
    });

    for (const invalidation of ['cancel', 'rebind', 'disconnect', 'revocation']) {
      it('discards a concurrent receipt after ' + invalidation + ' during its authorization read', async () => {
        const h = start();
        try {
          const release = h.register()!;
          const first = h.pendingCheck(0), second = h.pendingCheck(1);
          h.send(wheel); h.send(read); h.send(next);
          await settleAsyncWork(); expect(h.verify.callCount).to.equal(2);
          if (invalidation === 'cancel') release();
          if (invalidation === 'rebind') h.current.returns(false);
          if (invalidation === 'disconnect') h.end();
          if (invalidation === 'revocation') {
            first.reject(new Error('revoked')); await settleAsyncWork(); sinon.assert.calledOnce(h.close);
          }
          second.finish(); first.finish(); await settleAsyncWork();
          expect(h.received).not.to.include('read');
          if (invalidation === 'disconnect' || invalidation === 'revocation') expect(h.received).to.deep.equal([]);
        } finally { h.end(); }
      });
    }
  });

  it('discards queued legacy realtime frames after disconnect', async () => {
    const websocket = Object.assign(new EventEmitter(), { readyState: 1, resume: sinon.stub(), send: sinon.stub() });
    const socket = { ...createSocket(() => auth.assertDelegatedSessionActive()), route: 'realtime' };
    let finishSetup!: () => void;
    const setup = new Promise<void>(resolve => { finishSetup = resolve; });
    const received = sinon.stub().callsFake(async () => { await setup; });
    adapter.onMessage(received);
    bindSocket(adapter, websocket, socket, sinon.stub());

    websocket.emit('message', Buffer.from('{"type":"realtime.configure"}'), false);
    await settleAsyncWork();
    websocket.emit('message', Buffer.from('{"type":"text","text":"queued"}'), false);
    websocket.readyState = 3;
    websocket.emit('close');
    finishSetup();
    await settleAsyncWork();

    sinon.assert.calledOnce(received);
  });

  it('reports frame size and keeps queued Live commands bounded independently of audio', async () => {
    const websocket = Object.assign(new EventEmitter(), {
      readyState: 1,
      resume: sinon.stub(),
      send: sinon.stub()
    });
    const socket = {
      ...createSocket(() => auth.assertDelegatedSessionActive()),
      route: 'live'
    };
    const close = sinon.stub();

    bindSocket(adapter, websocket, socket, close);

    try {
      websocket.emit('message', Buffer.alloc(4833, 7), true);

      sinon.assert.calledWithExactly(close, 1009, 'Voice input limit exceeded');
      sinon.assert.calledWithExactly(logger.warn, 'Voice input limit exceeded', {
        connectionId: 'connection-1',
        binary: true,
        incomingBytes: 4833,
        queuedBytes: 0,
        queuedFrames: 0,
      });

      close.resetHistory();
      logger.warn.resetHistory();

      for (let index = 0; index < 3; index++)
        websocket.emit('message', Buffer.alloc(16_384, 32), false);

      sinon.assert.calledWithExactly(close, 1009, 'Voice input limit exceeded');
      sinon.assert.calledWithExactly(logger.warn, 'Voice input limit exceeded', {
        connectionId: 'connection-1',
        binary: false,
        incomingBytes: 16_384,
        queuedBytes: 32_768,
        queuedFrames: 2,
      });

      await settleAsyncWork();
    } finally {
      websocket.emit('close');
    }
  });

  it('bounds microphone bytes and frame count even when the receiver already holds a TCP batch', async () => {
    for (const [frameBytes, accepted] of [[4_832, 16], [992, 82], [32, 64]]) {
      const websocket = Object.assign(new EventEmitter(), {
        readyState: 1, pause: sinon.stub(), resume: sinon.stub(),
      });
      const socket = { ...createSocket(() => auth.assertDelegatedSessionActive()), route: 'live' };
      const close = sinon.stub().callsFake(() => { websocket.readyState = 2; });

      bindSocket(adapter, websocket, socket, close);

      try {
        for (let index = 0; index <= accepted; index++)
          websocket.emit('message', Buffer.alloc(frameBytes), true);

        sinon.assert.calledOnceWithExactly(close, 1009, 'Voice input limit exceeded');
        sinon.assert.calledWithExactly(logger.warn, 'Voice input limit exceeded', {
          connectionId: 'connection-1', binary: true, incomingBytes: frameBytes,
          queuedBytes: accepted * frameBytes, queuedFrames: accepted,
        });
      }
      finally {
        websocket.emit('close');
        await settleAsyncWork();
      }
    }
  });

  it('keeps ordered Live microphone frames flowing while a typed input is being persisted', async () => {
    const websocket = Object.assign(new EventEmitter(), { readyState: 1, resume: sinon.stub(), send: sinon.stub() });
    const socket = { ...createSocket(() => auth.assertDelegatedSessionActive()), route: 'live' };
    const close = sinon.stub();
    let finishInput!: () => void;
    const pending = new Promise<void>(resolve => {
      finishInput = resolve;
    });
    const received: number[] = [];
    const controls: string[] = [];
    adapter.onMessage(async input => {
      if (Buffer.isBuffer(input))
        received.push(input.readUInt16LE());
      else {
        const type = (input as { type: string }).type;
        controls.push(type);

        if (type === 'voice.input.text')
          await pending;
      }
    });
    bindSocket(adapter, websocket, socket, close);

    try {
      websocket.emit('message', Buffer.from('{"type":"voice.input.text"}'), false);

      await settleAsyncWork();

      websocket.emit('message', Buffer.from('{"type":"voice.recording.set"}'), false);

      for (let index = 0; index < 60; index++) {
        const pcm = Buffer.alloc(1952);
        pcm.writeUInt16LE(index);
        websocket.emit('message', pcm, true);

        await settleAsyncWork();
      }

      expect(received).to.deep.equal(Array.from({ length: 60 }, (_, index) => index));
      expect(controls).to.deep.equal(['voice.input.text']);
      sinon.assert.notCalled(close);

      auth.assertDelegatedSessionActive.rejects(new Error('revoked'));
      websocket.emit('message', Buffer.alloc(1952), true);

      await settleAsyncWork();

      expect(received).to.have.length(60);
      sinon.assert.calledWithExactly(close, 1008, 'Unauthorized: session is no longer active');
    } finally {
      finishInput();

      await settleAsyncWork();

      websocket.emit('close');
    }

    expect(controls).to.deep.equal(['voice.input.text', 'voice.recording.set']);
  });

  it('checks delegated authority before dispatching each message', async () => {
    const websocket = new EventEmitter();
    const close = sinon.stub();
    const message = sinon.stub().resolves();
    const socket = createSocket(() => auth.assertDelegatedSessionActive());
    adapter.onMessage(message);

    bindSocket(adapter, websocket, socket, close);
    websocket.emit('message', Buffer.from('{"type":"ping"}'), false);

    await settleAsyncWork();

    sinon.assert.calledOnce(auth.assertDelegatedSessionActive);
    sinon.assert.calledOnce(message);
    sinon.assert.notCalled(close);
  });

  it('closes a delegated socket instead of dispatching after authority is lost', async () => {
    const websocket = new EventEmitter();
    const close = sinon.stub();
    const message = sinon.stub().resolves();
    const socket = createSocket(() => auth.assertDelegatedSessionActive());
    auth.assertDelegatedSessionActive.rejects(new Error('revoked'));
    adapter.onMessage(message);

    bindSocket(adapter, websocket, socket, close);
    websocket.emit('message', Buffer.from('{"type":"ping"}'), false);

    await settleAsyncWork();

    sinon.assert.notCalled(message);
    sinon.assert.calledOnceWithExactly(close, 1008, 'Unauthorized: session is no longer active');
    expect(logger.warn.firstCall.args[0]).to.equal('WebSocket session is no longer authorized');
  });

  it('resumes the transport only after authenticated connection setup completes', async () => {
    const websocket = Object.assign(new EventEmitter(), { resume: sinon.stub() });
    const close = sinon.stub();
    const socket = createSocket(() => auth.assertDelegatedSessionActive());
    let completeConnection!: () => void;
    const connectionReady = new Promise<void>(resolve => {
      completeConnection = resolve;
    });

    bindSocket(adapter, websocket, socket, close, connectionReady);

    await settleAsyncWork();

    sinon.assert.notCalled(websocket.resume);

    completeConnection();

    await settleAsyncWork();

    sinon.assert.calledOnce(websocket.resume);
  });

  it('dispatches frames serially in wire order after connection setup', async () => {
    const websocket = new EventEmitter();
    const close = sinon.stub();
    const socket = createSocket(() => auth.assertDelegatedSessionActive());
    let finishFirst!: () => void;
    const firstPending = new Promise<void>(resolve => {
      finishFirst = resolve;
    });
    const handledTypes: string[] = [];
    const message = sinon.stub().callsFake(async input => {
      handledTypes.push(input.type);

      if (input.type === 'local_agent_hello') {
        await firstPending;
      }
    });
    adapter.onMessage(message);

    bindSocket(adapter, websocket, socket, close);
    websocket.emit('message', Buffer.from('{"type":"local_agent_hello"}'), false);
    websocket.emit('message', Buffer.from('{"type":"device_event"}'), false);

    await settleAsyncWork();

    expect(handledTypes).to.deep.equal(['local_agent_hello']);

    finishFirst();

    await settleAsyncWork();
    await settleAsyncWork();

    expect(handledTypes).to.deep.equal(['local_agent_hello', 'device_event']);
  });

  it('routes transcription frames only to the speech application and closes immediately on disconnect', async () => {
    const websocket = Object.assign(new EventEmitter(), { readyState: 1, resume: sinon.stub() });
    const socket = { ...createSocket(() => auth.assertDelegatedSessionActive()), route: 'realtime/transcriptions' };
    const otherHandler = sinon.stub();
    adapter.onMessage(otherHandler);
    bindSocket(adapter, websocket, socket, sinon.stub());
    websocket.emit('message', Buffer.from('{"type":"transcription.commit"}'), false);

    await settleAsyncWork();

    sinon.assert.calledWithExactly(transcription.handle, 'connection-1', 'user-1', { type: 'transcription.commit' });
    sinon.assert.notCalled(otherHandler);

    websocket.emit('close');

    sinon.assert.calledOnceWithExactly(transcription.close, 'connection-1', 'user-1');
  });

  it('rejects oversized and excessive queued transcription frames before dispatch', async () => {
    for (const frames of [[Buffer.alloc(65537)], Array.from({ length: 129 }, () => Buffer.from('{}'))]) {
      transcription.handle.resetHistory();
      transcription.close.resetHistory();
      const websocket = Object.assign(new EventEmitter(), { readyState: 1, resume: sinon.stub() });
      const socket = { ...createSocket(() => auth.assertDelegatedSessionActive()), route: 'realtime/transcriptions' };
      const close = sinon.stub().callsFake(() => {
        websocket.readyState = 3;
      });
      bindSocket(adapter, websocket, socket, close);

      for (const frame of frames)
        websocket.emit('message', frame, true);

      await settleAsyncWork();

      sinon.assert.calledWithExactly(close, 1009, 'Transcription input limit exceeded');
      sinon.assert.notCalled(transcription.handle);

      websocket.emit('close');
    }
  });

  it('counts UTF-8 string frames and enforces aggregate queued byte limits', async () => {
    for (const frames of [['語'.repeat(131073)], ['語'.repeat(100000), '語'.repeat(100000)]]) {
      transcription.handle.resetHistory();
      const websocket = Object.assign(new EventEmitter(), { readyState: 1, resume: sinon.stub() });
      const socket = { ...createSocket(() => auth.assertDelegatedSessionActive()), route: 'realtime/transcriptions' };
      const close = sinon.stub().callsFake(() => {
        websocket.readyState = 3;
      });
      bindSocket(adapter, websocket, socket, close);

      for (const frame of frames)
        websocket.emit('message', frame, false);

      await settleAsyncWork();

      sinon.assert.calledWithExactly(close, 1009, 'Transcription input limit exceeded');
      sinon.assert.notCalled(transcription.handle);

      websocket.emit('close');
    }
  });

  it('drains ordered Live PCM despite slow authority reads and does not cache successful authorization', async () => {
    const websocket = Object.assign(new EventEmitter(), { readyState: 1, resume: sinon.stub() });
    const close = sinon.stub().callsFake(() => {
      websocket.readyState = 3;
    });
    const socket = { ...createSocket(() => auth.assertDelegatedSessionActive()), route: 'live' };
    let authorize!: () => void;
    auth.assertDelegatedSessionActive.onFirstCall().returns(new Promise<void>(resolve => {
      authorize = resolve;
    }));
    const handled: number[] = [];
    adapter.onMessage(input => {
      handled.push((input as Buffer)[0]);
    });
    bindSocket(adapter, websocket, socket, close);

    for (let index = 0; index < 8; index++) {
      websocket.emit('message', Buffer.alloc(1952, index), true);

      await settleAsyncWork();
    }

    sinon.assert.calledOnce(auth.assertDelegatedSessionActive);
    expect(handled).to.deep.equal([]);

    authorize();

    await settleAsyncWork();

    expect(handled).to.deep.equal([0, 1, 2, 3, 4, 5, 6, 7]);
    sinon.assert.notCalled(close);

    auth.assertDelegatedSessionActive.rejects(new Error('revoked'));
    websocket.emit('message', Buffer.alloc(1952, 8), true);

    await settleAsyncWork();

    sinon.assert.calledTwice(auth.assertDelegatedSessionActive);
    expect(handled).to.have.length(8);
    sinon.assert.calledWithExactly(close, 1008, 'Unauthorized: session is no longer active');

    websocket.emit('close');
  });

  it('awaits recording drain after the final Live socket has gone and shares repeated disconnects', async () => {
    const voice = sinon.createStubInstance(VoiceSessionAppService);
    let complete!: () => void;
    voice.drain.returns(new Promise<void>(resolve => {
      complete = resolve;
    }));
    Reflect.set(adapter, 'voiceSessions', () => voice);
    const first = adapter.disconnect();

    expect(adapter.disconnect()).to.equal(first);

    let stopped = false;
    void first.then(() => {
      stopped = true;
    });

    await settleAsyncWork();

    sinon.assert.calledOnce(voice.drain);
    expect(stopped).to.equal(false);

    complete();

    await first;

    expect(stopped).to.equal(true);
  });

  for (const value of ['{invalid', 'null', '7', '[]']) {
    it(`returns a structured error for malformed Live command ${value}`, async () => {
      const websocket = Object.assign(new EventEmitter(), {
        readyState: 1,
        bufferedAmount: 0,
        resume: sinon.stub(),
        send: sinon.stub()
      });
      const socket = { ...createSocket(() => auth.assertDelegatedSessionActive()), route: 'live' };
      const close = sinon.stub();
      const message = sinon.stub();
      adapter.onMessage(message);
      bindSocket(adapter, websocket, socket, close);
      websocket.emit('message', Buffer.from(value), false);

      await settleAsyncWork();

      sinon.assert.notCalled(message);
      sinon.assert.calledWithExactly(close, 1008, 'Malformed voice command');
      expect(JSON.parse(websocket.send.firstCall.args[0]).payload.code).to.equal('voice_invalid_json');

      websocket.emit('close');
    });
  }

  for (const platform of ['google', 'vertex']) {
    it(`rejects untrusted ${platform} voice browser origins before upgrading`, () => {
      adapter.setup();
      const socket = { write: sinon.stub(), destroy: sinon.stub() };
      server.emit('upgrade', { url: `/realtime?platform=${platform}`, headers: { origin: 'https://untrusted.example' } }, socket, Buffer.alloc(0));

      sinon.assert.calledWith(socket.write, sinon.match('403 Forbidden'));
      sinon.assert.calledOnce(socket.destroy);
    });

    it(`requires an origin or authorization header for ${platform} voice upgrades`, () => {
      adapter.setup();
      const socket = { write: sinon.stub(), destroy: sinon.stub() };
      server.emit('upgrade', { url: `/realtime?platform=${platform}`, headers: { cookie: 'opaque' } }, socket, Buffer.alloc(0));

      sinon.assert.calledOnce(socket.destroy);
    });
  }

  it('releases string frame byte accounting after dispatch', async () => {
    const websocket = Object.assign(new EventEmitter(), { readyState: 1, resume: sinon.stub() });
    const socket = { ...createSocket(() => auth.assertDelegatedSessionActive()), route: 'realtime/transcriptions' };
    const close = sinon.stub();
    bindSocket(adapter, websocket, socket, close);
    const config = { type: 'transcription.configure', config: { keywords: Array(1000).fill('語'.repeat(100)) } };

    for (let index = 0; index < 3; index++) {
      websocket.emit('message', JSON.stringify(config), false);

      await settleAsyncWork();
    }

    sinon.assert.calledThrice(transcription.handle);
    sinon.assert.notCalled(close);

    websocket.emit('close');
  });

  it('accepts bounded multilingual vocabulary configuration without relaxing audio limits', async () => {
    const websocket = Object.assign(new EventEmitter(), { readyState: 1, resume: sinon.stub() });
    const socket = { ...createSocket(() => auth.assertDelegatedSessionActive()), route: 'realtime/transcriptions' };
    const close = sinon.stub();
    bindSocket(adapter, websocket, socket, close);
    const config = {
      type: 'transcription.configure',
      config: { model: 'google/gemini-3.5-transcribe-live', keywords: Array(1000).fill('語'.repeat(100)) }
    };
    websocket.emit('message', Buffer.from(JSON.stringify(config)), false);

    await settleAsyncWork();

    sinon.assert.calledWithExactly(transcription.handle, 'connection-1', 'user-1', config);
    sinon.assert.notCalled(close);

    websocket.emit('message', Buffer.alloc(393217), false);

    sinon.assert.calledWithExactly(close, 1009, 'Transcription input limit exceeded');

    websocket.emit('close');
  });
});

function bindSocket(
  adapter: WSAdapter,
  websocket: EventEmitter,
  socket: SocketWrapper,
  close: sinon.SinonStub,
  connectionReady: Promise<void> = Promise.resolve(),
): void {
  const bindAuthenticatedSocket = Reflect.get(adapter, 'bindAuthenticatedSocket') as (
    ws: EventEmitter,
    socket: SocketWrapper,
    connectionReady: Promise<void>,
    closeSocket: sinon.SinonStub,
  ) => void;
  bindAuthenticatedSocket.call(adapter, websocket, socket, connectionReady, close);
}

function createSocket(assertAuthorized: () => Promise<void>): SocketWrapper {
  return {
    connectionId: 'connection-1',
    userId: 'user-1',
    actorServiceUserId: 'bot-1',
    actorApiKeyId: 'key-1',
    route: 'session',
    send: () => undefined,
    on: () => undefined,
    close: () => undefined,
    assertAuthorized,
  };
}

async function settleAsyncWork(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve));
}
