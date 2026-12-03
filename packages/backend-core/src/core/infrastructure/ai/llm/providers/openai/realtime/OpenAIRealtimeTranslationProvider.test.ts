import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import sinon from 'sinon';
import WebSocket from 'ws';
import { ConfigService } from '@gaia-framework/config';
import { WinstonLoggerService } from '../../../../../services/logging/WinstonLoggerService.js';
import { OpenAIRealtimeTranslationProvider } from './OpenAIRealtimeTranslationProvider.js';

class TranslationSocket extends EventEmitter {
  readonly send = sinon.stub();
  readonly terminate = sinon.stub();
  readyState: number = WebSocket.CONNECTING;
}

class TestTranslationProvider extends OpenAIRealtimeTranslationProvider {
  readonly sockets: TranslationSocket[] = [];
  protected override createWebSocket(): WebSocket {
    const socket = new TranslationSocket();
    this.sockets.push(socket);
    return socket as unknown as WebSocket;
  }
}

describe('translation startup closure', () => {
  const sandbox = sinon.createSandbox();
  let provider: TestTranslationProvider;

  beforeEach(() => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.returns('test-key');
    provider = new TestTranslationProvider(sandbox.createStubInstance(WinstonLoggerService), config);
  });

  afterEach(() => {
    provider.closeConnection('translation-1');
    sandbox.restore();
  });

  function open() {
    return provider.openTranslationConnectionIfNotExists('translation-1', { targetLanguage: 'es' });
  }

  function acknowledge(socket: TranslationSocket) {
    socket.readyState = WebSocket.OPEN;
    socket.emit('open');
    socket.emit('message', Buffer.from(JSON.stringify({ type: 'session.updated' })));
  }

  it('preserves startup failure and allows retry without reviving the failed transport', async () => {
    const opening = open();
    const rejected = assert.rejects(opening, { name: 'Error', message: 'WebSocket closed' });
    provider.sockets[0].emit('close');
    await rejected;

    const retry = open();
    provider.sockets[0].emit('open');
    provider.sockets[0].emit('close');
    sinon.assert.notCalled(provider.sockets[0].send);
    acknowledge(provider.sockets[1]);
    assert.equal(await retry, provider.sockets[1]);
  });

  it('shares the upstream connection and waits for the configured language before sending audio', async () => {
    const first = open();
    const duplicate = open();
    assert.equal(provider.sockets.length, 1);

    provider.sockets[0].emit('open');
    await assert.rejects(provider.sendTranslationAudio(new Uint8Array(2), 'translation-1'), /not configured/);
    provider.sockets[0].emit('message', Buffer.from('{"type":"session.updated"}'));
    assert.equal(await first, await duplicate);
    await provider.sendTranslationAudio(new Uint8Array(2), 'translation-1');
    sinon.assert.calledTwice(provider.sockets[0].send);
  });

  it('cancels connecting sockets and times out a provider that never acknowledges setup', async () => {
    const clock = sandbox.useFakeTimers();
    const cancelled = assert.rejects(open(), /WebSocket closed/);
    provider.closeConnection('translation-1');
    await cancelled;
    sinon.assert.calledOnce(provider.sockets[0].terminate);

    const timedOut = assert.rejects(open(), /setup timed out/);
    await clock.tickAsync(10001);
    await timedOut;
    sinon.assert.calledOnce(provider.sockets[1].terminate);
  });

  it('notifies the active client on an unexpected upstream disconnect', async () => {
    const failed = sandbox.stub();
    provider.onError(failed);
    const opening = open();
    acknowledge(provider.sockets[0]);
    await opening;
    provider.sockets[0].emit('close');
    sinon.assert.calledOnce(failed);
    assert.equal(failed.firstCall.args[0].error.code, 'realtime_connection_lost');
    await assert.rejects(provider.sendTranslationAudio(new Uint8Array(2), 'translation-1'), /not configured/);
  });
});
