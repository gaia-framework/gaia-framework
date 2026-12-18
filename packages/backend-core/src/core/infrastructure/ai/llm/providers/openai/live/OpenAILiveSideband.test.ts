import assert from 'node:assert/strict';
import { once } from 'node:events';
import OpenAI from 'openai';
import sinon from 'sinon';
import { WebSocketServer, type WebSocket } from 'ws';
import { OpenAILiveSideband } from './OpenAILiveSideband.js';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';

describe('Live recording sideband recovery', () => {
  const sandbox = sinon.createSandbox();
  let server: WebSocketServer;
  let sideband: OpenAILiveSideband;

  afterEach(async () => {
    sideband?.close();
    sandbox.restore();
    for (const socket of server?.clients ?? []) socket.terminate();
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  });

  async function fixture(mode: 'archive' | 'control' = 'archive') {
    server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    const clock = sandbox.useFakeTimers({ now: 1000, toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const events: VoiceProviderEvent[] = [];
    const acknowledge = sandbox.spy();
    sideband = new OpenAILiveSideband(new OpenAI({
      apiKey: 'disposable-test', baseURL: `http://127.0.0.1:${address.port}/v1`
    }), 'synthetic-provider-session', mode === 'archive' ? event => events.push(event) : undefined, acknowledge);
    const accepted = once(server, 'connection');
    await sideband.connect();
    const [socket] = await accepted as [WebSocket];
    const speech = new Uint8Array([255, 127]);
    const reflected = (target: WebSocket, start = 200) => target.send(JSON.stringify({
      type: 'session.output_audio.delta', start_ms: start, end_ms: start + 200,
      delta: Buffer.alloc(9600).toString('base64')
    }));
    const flush = async () => {
      for (let index = 0; index < 20; index++) await new Promise<void>(resolve => setImmediate(resolve));
    };
    return { socket, clock, speech, reflected, flush, events, acknowledge };
  }

  it('keeps control-only commands available during sustained primary speech without reflected audio', async () => {
    const f = await fixture('control');
    for (let second = 0; second < 20; second++) {
      sideband.observePrimaryAudio(f.speech);
      await f.clock.tickAsync(1000);
    }

    assert.equal(sideband.ready, true);
    assert.equal(f.clock.countTimers(), 0);
    const command = { type: 'session.commentary.append', event_id: 'late', delegation_id: null, content: 'Result' };
    const received = once(f.socket, 'message');
    assert(sideband.send(command));
    const [data] = await received;
    assert.deepEqual(JSON.parse(data.toString()), command);

    // Unexpected reflected audio must never become a second source for this recording.
    f.reflected(f.socket);
    f.socket.send(JSON.stringify({ type: 'session.output_audio.delta', delta: 'invalid' }));
    const ack = { type: 'session.commentary.appended', client_event_id: 'late' };
    f.socket.send(JSON.stringify(ack));
    await f.flush();
    sinon.assert.calledWithExactly(f.acknowledge, ack);
    assert.deepEqual(f.events, []);
  });

  it('reattaches a disconnected control-only socket without reporting a recording gap', async () => {
    const f = await fixture('control');
    const attached = once(server, 'connection');
    f.socket.terminate();
    await f.flush();
    assert.equal(sideband.ready, false);

    await f.clock.tickAsync(500);
    const [replacement] = await attached as [WebSocket];
    const ack = { type: 'session.commentary.appended', client_event_id: 'after-reconnect' };
    replacement.send(JSON.stringify(ack));
    await f.flush();

    assert.equal(sideband.ready, true);
    sinon.assert.calledOnceWithExactly(f.acknowledge, ack);
    assert.deepEqual(f.events, []);
  });

  it('does not call an open socket healthy before audio, or reconnect for silence', async () => {
    const f = await fixture();
    assert.equal(f.events.length, 0);
    await f.clock.tickAsync(10_000);
    sideband.observePrimaryAudio(new Uint8Array(480));
    await f.clock.tickAsync(2000);
    assert.equal(f.events.length, 0);
    f.reflected(f.socket);
    await f.flush();
    assert(f.events.some(event => event.type === 'archive_state' && event.status === 'connected'));
    assert(f.events.some(event => event.type === 'archive_audio' && event.startMs === 200 && event.endMs === 400));
  });

  it('reattaches a stalled observer without replaying commands and resumes on new frames', async () => {
    const f = await fixture();
    const received = once(f.socket, 'message');
    sideband.send({ type: 'session.commentary.append', event_id: 'once', delegation_id: null, content: 'Synthetic result' });
    await received;
    f.reflected(f.socket);
    await f.flush();
    await f.clock.tickAsync(5000);
    sideband.observePrimaryAudio(f.speech);
    const attached = once(server, 'connection');
    await f.clock.tickAsync(1500);
    const [replacement] = await attached as [WebSocket];
    let messages = 0;
    replacement.on('message', () => messages++);
    await f.flush();
    assert(f.events.some(event => event.type === 'archive_state' && event.reason === 'reflected_audio_stalled'));
    assert.equal(messages, 0, 'Reattachment must not replay an uncertain command');
    f.reflected(replacement, 6800);
    await f.flush();
    assert.equal(f.events.filter(event => event.type === 'archive_state' && event.status === 'connected').length, 2);
  });

  it('archives buffered frames released by a retiring socket without accepting its control events', async () => {
    const f = await fixture();
    const retiring = sideband['socket']!;
    const terminate = retiring.socket.platformSocket.terminate.bind(retiring.socket.platformSocket);
    sandbox.stub(retiring.socket.platformSocket, 'terminate').callsFake(() => {
      retiring.socket.platformSocket.emit('message', Buffer.from(JSON.stringify({ type: 'session.output_audio.delta', start_ms: 200, end_ms: 400,
        delta: Buffer.alloc(9600).toString('base64') })), false);
      retiring.socket.platformSocket.emit('message', Buffer.from(JSON.stringify({ type: 'session.commentary.appended', client_event_id: 'uncertain' })), false);
      terminate();
    });
    await f.clock.tickAsync(6000);
    sideband.observePrimaryAudio(f.speech);
    await f.clock.tickAsync(1000);
    assert.equal(f.events.filter(event => event.type === 'archive_audio').length, 1);
    assert.equal(f.events.filter(event => event.type === 'archive_state' && event.status === 'connected').length, 0);
    assert.equal(f.acknowledge.callCount, 0);
  });

  it('bounds reattachment attempts and cancels monitoring on close', async () => {
    const f = await fixture();
    for (let attempt = 0; attempt < 2; attempt++) {
      await f.clock.tickAsync(6000);
      sideband.observePrimaryAudio(f.speech);
      const attached = once(server, 'connection');
      await f.clock.tickAsync(2000);
      await attached;
      await f.flush();
    }
    await f.clock.tickAsync(6000);
    sideband.observePrimaryAudio(f.speech);
    await f.clock.tickAsync(2000);
    assert.equal(sideband.ready, false);
    assert.equal(f.events.filter(event => event.type === 'archive_state' && event.status === 'interrupted').length, 3);
    sideband.close();
    await f.clock.tickAsync(20_000);
    assert.equal(f.clock.countTimers(), 0);
  });
});
