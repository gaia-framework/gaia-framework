import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import sinon from 'sinon';
import WebSocket from 'ws';
import { VertexLiveAuthorizationError } from '../../../../../src/core/infrastructure/ai/llm/providers/google/realtime/GoogleLiveSocket.js';
import { GoogleCallSocket } from '../../../../../src/infrastructure/code/speech/providers/GoogleCallSocket.js';

const setup = {
  setup: {
    model: 'projects/demo/locations/us-central1/publishers/google/models/gemini-3.8-live',
    systemInstruction: { parts: [{ text: 'Discuss the task.' }] },
    contextWindowCompression: { slidingWindow: {} },
  },
};
const frame = { realtimeInput: { audio: { data: 'AA==' } } };
const end = { realtimeInput: { audioStreamEnd: true } };

class Socket extends EventEmitter {
  readyState: number = WebSocket.CONNECTING;
  bufferedAmount = 0;
  writes: unknown[] = [];
  close = sinon.spy();
  terminate = sinon.spy();

  send(text: string) {
    this.writes.push(JSON.parse(text));
  }

  ready() {
    this.readyState = WebSocket.OPEN;
    this.emit('open');
    this.receive({ setupComplete: {} });
  }

  receive(event: object) {
    this.emit('message', JSON.stringify(event));
  }
}

function fixture(model = 'gemini-3.8-live') {
  const clock = sinon.useFakeTimers();
  const sockets: Socket[] = [];
  const call = { event: sinon.spy(), busy: sinon.stub().returns(false), failed: sinon.spy() };
  const connect = () => {
    const socket = new Socket();
    sockets.push(socket);
    return socket as unknown as WebSocket;
  };
  const session = new GoogleCallSocket(model, setup, connect, call);
  session.start();
  const first = sockets[0];
  first.ready();
  return { clock, call, sockets, session, first };
}

describe('Code Google and Vertex socket lifetime', () => {
  afterEach(() => sinon.restore());

  it('ends once on expired Vertex credentials after a pause without replaying the new utterance', () => {
    const { clock, first, call, sockets, session } = fixture();
    clock.tick(100_001);
    session.send(frame);
    assert.equal(sockets.length, 2);
    first.emit('error', new VertexLiveAuthorizationError());
    sinon.assert.notCalled(call.failed);
    sockets[1].emit('error', new VertexLiveAuthorizationError());
    sockets[1].emit('close', 1006);
    clock.tick(60_000);
    sinon.assert.calledOnceWithExactly(call.failed, 'vertex-auth');
    assert.equal(sockets.length, 2);
    assert.deepEqual(sockets[1].writes, []);
  });

  it('reports depleted credits without retrying or forwarding provider text', () => {
    const { clock, first, call, sockets } = fixture();
    first.emit('close', 1011, Buffer.from('Your prepayment credits are depleted. Private account link'));
    clock.tick(20_000);
    sinon.assert.calledOnceWithExactly(call.failed, 'credits');
    assert.equal(sockets.length, 1);
  });

  it('recognizes a credit rejection in a provider event before the close frame', () => {
    const { first, call, sockets } = fixture();
    first.receive({ error: { message: 'Your prepayment credits are depleted. Private account link' } });
    first.emit('close', 1006);
    sinon.assert.calledOnceWithExactly(call.failed, 'credits');
    assert.equal(sockets.length, 1);
  });

  it('parks muted calls before the upstream inactivity cutoff and wakes for fresh input only', () => {
    const { clock, session, sockets, first, call } = fixture();
    session.send(frame);
    clock.tick(95_000);
    session.send(end);
    clock.tick(99_999);
    sinon.assert.notCalled(first.close);
    clock.tick(1);
    sinon.assert.calledOnce(first.close);
    clock.tick(15 * 60_000);
    assert.equal(sockets.length, 1);
    first.emit('close', 1000);
    first.emit('error', new Error('retired'));
    first.receive({ serverContent: { inputTranscription: { text: 'Code task repeat' } } });
    sinon.assert.calledOnce(call.event);

    session.send(frame);
    session.send(end);
    assert.equal(sockets.length, 2);
    const next = sockets[1];
    assert.deepEqual(next.writes, []);
    next.ready();
    assert.deepEqual(next.writes, [setup, frame, end]);
    next.receive({ setupComplete: {} });
    assert.deepEqual(next.writes, [setup, frame, end]);
    sinon.assert.calledOnce(call.event);
    sinon.assert.notCalled(call.failed);
    session.close();
    assert.equal(clock.countTimers(), 0);
  });

  it('ignores a late audioStreamEnd on both a parked and a replacement text-only socket', () => {
    const { session, first, sockets } = fixture();
    session.send(frame);
    first.receive({ goAway: { timeLeft: '60s' } });
    session.send(end);
    assert.equal(sockets.length, 1);

    const prompt = { realtimeInput: { text: 'Say hello' } };
    session.send(prompt);
    session.send(end);
    sockets[1].ready();
    assert.deepEqual(sockets[1].writes, [setup, prompt]);
    session.send(frame);
    session.send(end);
    session.send(end);
    assert.deepEqual(sockets[1].writes, [setup, prompt, frame, end]);
    session.close();
  });

  it('waits through a caller utterance and provider playback before acting on goAway', () => {
    const { clock, session, first, call } = fixture();
    session.activity();
    session.send(frame);
    first.receive({ goAway: { timeLeft: '60s' } });
    clock.tick(2000);
    sinon.assert.notCalled(first.close);
    call.busy.returns(true);
    clock.tick(14_000);
    sinon.assert.notCalled(first.close);
    first.receive({ serverContent: { turnComplete: true } });
    sinon.assert.calledWithExactly(call.event, { serverContent: { turnComplete: true } });
    call.busy.returns(false);
    clock.tick(500);
    sinon.assert.calledOnce(first.close);
    session.close();
    assert.equal(clock.countTimers(), 0);
  });

  it('does not let a noisy microphone block rotation in the absence of provider speech', () => {
    const { session, first, sockets, clock } = fixture();
    session.activity();
    first.receive({ goAway: { timeLeft: '60s' } });
    for (let i = 0; i < 120; i++) {
      session.activity();
      session.send(frame);
      clock.tick(100);
    }
    sinon.assert.calledOnce(first.close);
    session.send(frame);
    const fresh = sockets[1];
    fresh.ready();
    assert.deepEqual(fresh.writes, [setup, frame]);
    assert.equal(first.writes.length, 121);
    session.close();
  });

  for (const [model, minutes, socketsExpected] of [
    ['gemini-3.8-live', 24, 3],
    ['gemini-4-live', 125, 3],
  ] as const) {
    it('keeps silent microphones active and rotates ' + model + ' before expiry even without goAway', () => {
      const { clock, session, sockets, call } = fixture(model);
      const writes = minutes * 60;
      for (let index = 0; index < writes; index++) {
        session.send(frame);
        const active = sockets[sockets.length - 1];
        if (active.readyState === WebSocket.CONNECTING) active.ready();
        clock.tick(1000);
      }
      assert.equal(sockets.length, socketsExpected);
      assert.equal(
        sockets.reduce((sum, socket) => sum + socket.writes.length - 1, 0),
        writes,
      );
      sinon.assert.calledOnce(call.event);
      sinon.assert.notCalled(call.failed);
      session.close();
      for (const socket of sockets) sinon.assert.calledOnce(socket.close);
      assert.equal(clock.countTimers(), 0);
    });
  }

  it('recovers one quiet 1006 close, forwarding only new frames after setup', () => {
    const { session, first, sockets, clock, call } = fixture();
    session.send(frame);
    first.receive({ serverContent: { turnComplete: true } });
    clock.tick(3500);
    first.emit('close', 1006);
    session.send(end);
    const fresh = { realtimeInput: { audio: { data: 'AQ==' } } };
    session.send(fresh);
    clock.tick(999);
    assert.equal(sockets.length, 1);
    clock.tick(1);
    const next = sockets[1];
    assert.deepEqual(next.writes, []);
    next.ready();
    assert.deepEqual(next.writes, [setup, fresh]);
    first.receive({ serverContent: { inputTranscription: { text: 'Duplicate command' } } });
    sinon.assert.calledTwice(call.event);
    sinon.assert.notCalled(call.failed);

    clock.tick(5000);
    next.emit('close', 1006);
    clock.tick(60_000);
    assert.equal(sockets.length, 2);
    sinon.assert.calledOnce(call.failed);
    assert.equal(clock.countTimers(), 0);
  });

  it('keeps a muted call parked through an outage and cancels replacement on hangup', () => {
    const { session, first, sockets, clock, call } = fixture();
    clock.tick(5000);
    first.emit('close', 1006);
    clock.tick(130_000);
    assert.equal(sockets.length, 1);
    session.send(frame);
    const next = sockets[1];
    next.ready();
    clock.tick(3000);
    next.emit('close', 1006);
    session.send(frame);
    session.close();
    clock.tick(2000);
    assert.equal(sockets.length, 2);
    sinon.assert.notCalled(call.failed);
    assert.equal(clock.countTimers(), 0);
  });

  for (const reason of [
    'recent input',
    'recent reply',
    'pending text',
    'busy',
    'auth',
    'quit',
    'startup',
    'error',
  ]) {
    it('does not recover after ' + reason, () => {
      const { session, first, sockets, clock, call } = fixture();
      clock.tick(5000);
      let current = first;
      if (reason === 'startup') {
        first.receive({ goAway: {} });
        session.send(frame);
        current = sockets[1];
      }
      if (reason === 'recent input') session.activity();
      if (reason === 'recent reply') first.receive({ serverContent: { turnComplete: true } });
      if (reason === 'pending text') {
        session.send({ realtimeInput: { text: 'Verify status' } });
        clock.tick(10_000);
      }
      if (reason === 'busy') call.busy.returns(true);
      if (reason === 'error') first.emit('error', new Error('Rejected'));
      current.emit('close', reason === 'quit' ? 1000 : reason === 'auth' ? 1008 : 1006);
      clock.tick(30_000);
      assert.throws(() => session.send(frame));
      assert.equal(sockets.length, reason === 'startup' ? 2 : 1);
      sinon.assert.calledOnce(call.failed);
      assert.equal(clock.countTimers(), 0);
    });
  }

  it('bounds the backlog when a replacement stalls and discards held frames on hangup', () => {
    const { session, first, sockets, clock } = fixture();
    first.receive({ goAway: {} });
    const packet = { realtimeInput: { audio: { data: 'A'.repeat(6400) } } };
    for (let count = 0; count < 75; count++) session.send(packet);
    assert.throws(() => {
      for (let count = 0; count < 5; count++) session.send(packet);
    }, /backlog/);
    session.close();
    sockets[1].ready();
    assert.deepEqual(sockets[1].writes, []);
    assert.equal(clock.countTimers(), 0);
  });

  for (const failure of ['provider', 'close', 'timeout', 'hangup']) {
    it('discards unsent input on ' + failure + ' during replacement without retrying a command', () => {
      const { clock, session, first, sockets, call } = fixture();
      first.receive({ goAway: { timeLeft: '30s' } });
      session.send({ realtimeInput: { text: 'Test instruction' } });
      const next = sockets[1];
      if (failure === 'provider') next.receive({ error: { message: 'error' } });
      if (failure === 'close') next.emit('close', 1008);
      if (failure === 'hangup') session.close();
      clock.tick(15_000);
      next.ready();
      assert.deepEqual(next.writes, []);
      assert.throws(() => session.send(frame));
      assert.equal(sockets.length, 2);
      if (failure === 'hangup') sinon.assert.notCalled(call.failed);
      else sinon.assert.calledOnce(call.failed);
      assert.equal(clock.countTimers(), 0);
    });
  }
});
