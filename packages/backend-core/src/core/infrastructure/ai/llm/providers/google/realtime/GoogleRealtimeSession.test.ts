import { expect } from 'chai';
import sinon from 'sinon';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { GoogleRealtimeSession } from './GoogleRealtimeSession.js';
import type { SetupEvent } from './types.js';

describe('GoogleRealtimeSession', () => {
  const sandbox = sinon.createSandbox();
  let session: GoogleRealtimeSession;
  let sockets: Array<{ ws: sinon.SinonStubbedInstance<WebSocket>; events: EventEmitter }>;
  let callbacks: { event: sinon.SinonStub; ready: sinon.SinonStub; reconnecting: sinon.SinonStub; failed: sinon.SinonStub };
  const setup: SetupEvent = { setup: { model: 'models/gemini-4-live', sessionResumption: {} } };
  function receive(event: object, index = sockets.length - 1) { sockets[index].events.emit('message', Buffer.from(JSON.stringify(event))); }
  function ready() { sockets.at(-1)!.events.emit('open'); receive({ setupComplete: {} }); }
  function checkpoint() { receive({ serverContent: { modelTurn: { parts: [{ text: 'Done' }] }, turnComplete: true } }); receive({ sessionResumptionUpdate: { resumable: true, newHandle: 'private-handle' } }); }
  function startSession(waitsForIdle = false) {
    sockets = [];
    callbacks = { event: sandbox.stub(), ready: sandbox.stub(), reconnecting: sandbox.stub(), failed: sandbox.stub() };
    session = new GoogleRealtimeSession(setup, () => {
      const ws = sandbox.createStubInstance(WebSocket);
      const events = new EventEmitter();
      ws.on.callsFake(((event: string, listener: (...args: unknown[]) => void) => { events.on(event, listener); return ws; }) as typeof ws.on);
      Object.defineProperty(ws, 'readyState', { value: WebSocket.OPEN });
      Object.defineProperty(ws, 'bufferedAmount', { value: 0, configurable: true });
      sockets.push({ ws, events });
      return ws;
    }, callbacks, waitsForIdle);
    void session.opened.catch(() => {});
    session.start();
  }
  beforeEach(() => startSession());
  afterEach(() => { session.close(); sandbox.restore(); });

  it('waits for setup acknowledgement and keeps input ordered', async () => {
    const text = (value: string) => ({ realtimeInput: { text: value } });
    session.send(text('first')); session.send(text('second'));
    expect(sockets[0].ws.send.callCount).to.equal(0);
    ready(); await session.opened;
    expect(sockets[0].ws.send.getCalls().map(call => JSON.parse(call.args[0] as string))).to.deep.equal([
      { setup: { model: setup.setup.model, sessionResumption: {} } }, text('first'), text('second'),
    ]);
  });

  it('resumes only a completed checkpoint and never replays previously sent text', () => {
    ready(); session.send({ realtimeInput: { text: 'remember' } }); checkpoint();
    sockets[0].events.emit('close', 1006);
    expect(sockets).to.have.lengthOf(2);
    session.send({ realtimeInput: { text: 'new input' } });
    ready();
    const sends = sockets[1].ws.send.getCalls().map(call => JSON.parse(call.args[0] as string));
    expect(sends[0].setup.sessionResumption).to.deep.equal({ handle: 'private-handle' });
    expect(sends[0].setup.model).to.equal(setup.setup.model);
    expect(sends[1]).to.deep.equal({ realtimeInput: { text: 'new input' } });
    expect(sends).to.have.lengthOf(2);
    expect(callbacks.ready.lastCall.args[1]).to.equal(true);
    expect(JSON.stringify(callbacks.ready.args)).not.to.contain('private-handle');
  });

  it('does not replay uncertain input after a checkpoint', () => {
    ready(); checkpoint(); session.send({ realtimeInput: { text: 'unconfirmed' } });
    sockets[0].events.emit('close', 1006);
    sinon.assert.calledWith(callbacks.failed, 'realtime_resumption_unconfirmed');
    expect(sockets).to.have.lengthOf(1);
  });

  it('queues new audio on GoAway while allowing a synchronous tool reply to drain', () => {
    ready(); receive({ toolCall: { functionCalls: [{ id: 'call', name: 'lookup', args: {} }] } });
    receive({ goAway: { timeLeft: '10s' } });
    session.send({ realtimeInput: { text: 'queued' } });
    session.send({ toolResponse: { functionResponses: [{ id: 'call', name: 'lookup', response: { output: 'ok' } }] } });
    expect(sockets[0].ws.send.lastCall.args[0]).to.contain('toolResponse');
    checkpoint(); expect(sockets).to.have.lengthOf(2); ready();
    expect(sockets[1].ws.send.lastCall.args[0]).to.contain('queued');
  });

  for (const settled of ['answered', 'cancelled'] as const) {
    it(`can resume after a duplicate proposal for an already ${settled} tool`, () => {
      ready();
      const call = { toolCall: { functionCalls: [{ id: 'same-call', name: 'lookup', args: {} }] } };
      receive(call);
      if (settled === 'cancelled') receive({ toolCallCancellation: { ids: ['same-call'] } });
      else session.send({ toolResponse: { functionResponses: [{ id: 'same-call', name: 'lookup', response: { output: 'done' } }] } });

      receive(call);
      checkpoint();
      sockets[0].events.emit('close', 1006);

      expect(sockets).to.have.length(2);
      ready();
      sinon.assert.notCalled(callbacks.failed);
      expect(sockets[1].ws.send.firstCall.args[0]).to.contain('private-handle');
    });
  }

  it('refuses resumption while a background function call is outstanding', () => {
    ready();
    receive({ toolCall: { functionCalls: [{ id: 'pending', name: 'lookup', args: {} }] } });
    checkpoint();
    sockets[0].events.emit('close', 1006);

    sinon.assert.calledWithExactly(callbacks.failed, 'realtime_resumption_unconfirmed');
    expect(sockets).to.have.length(1);
  });

  describe('background tool results in Extended Thinking', () => {
    const result = { toolResponse: { functionResponses: [{ id: 'lookup', name: 'weather', response: { output: 'clear' } }] } };

    beforeEach(() => {
      session.close();
      startSession(true);
      ready();
      session.send({ realtimeInput: { text: 'What is the weather?' } });
      receive({ toolCall: { functionCalls: [{ id: 'lookup', name: 'weather', args: {} }] } });
      receive({ serverContent: { outputTranscription: { text: 'Checking.' }, turnComplete: true, interactionStatus: 'IN_PROGRESS' } });
    });

    function finishWithHandle() {
      receive({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } });
      receive({ sessionResumptionUpdate: { resumable: true, newHandle: 'final-handle' } });
      sockets[0].events.emit('close', 1006);
    }

    it('resumes after the tool result, final speech, and the IDLE checkpoint without replaying the result', () => {
      session.send(result);
      receive({ serverContent: { outputTranscription: { text: 'It is clear.' } } });
      finishWithHandle();

      expect(sockets).to.have.length(2);
      ready();
      expect(sockets[1].ws.send.callCount).to.equal(1);
      expect(JSON.parse(sockets[1].ws.send.firstCall.args[0] as string).setup.sessionResumption).to.deep.equal({ handle: 'final-handle' });
      sinon.assert.notCalled(callbacks.failed);
    });

    for (const input of [{ text: 'Detroit instead' }, { audio: { mimeType: 'audio/pcm;rate=24000', data: 'AQI=' } }]) {
      it(`refuses a checkpoint with unconfirmed ${'text' in input ? 'text' : 'microphone audio'} during the same interaction`, () => {
        session.send({ realtimeInput: input });
        session.send(result);
        receive({ serverContent: { outputTranscription: { text: 'It is clear.' } } });
        finishWithHandle();

        expect(sockets).to.have.length(1);
        sinon.assert.calledWithExactly(callbacks.failed, 'realtime_resumption_unconfirmed');
      });
    }

    it('refuses an IDLE checkpoint before the provider has produced any output after the tool result', () => {
      session.send(result);
      finishWithHandle();

      expect(sockets).to.have.length(1);
      sinon.assert.calledWithExactly(callbacks.failed, 'realtime_resumption_unconfirmed');
    });
  });

  it('keeps a new caller utterance uncertain when the first provider output was a tool proposal', () => {
    session.close();
    startSession(true);
    ready();
    session.send({ realtimeInput: { text: 'Weather in Monroe?' } });
    receive({ toolCall: { functionCalls: [{ id: 'weather', name: 'lookup', args: {} }] } });
    session.send({ realtimeInput: { text: 'Detroit instead' } });
    session.send({ toolResponse: { functionResponses: [{ id: 'weather', name: 'lookup', response: { output: 'clear in Monroe' } }] } });
    receive({ serverContent: { outputTranscription: { text: 'Clear in Monroe.' }, turnComplete: true, interactionStatus: 'IDLE' } });
    receive({ sessionResumptionUpdate: { resumable: true, newHandle: 'uncertain' } });
    sockets[0].events.emit('close', 1006);

    expect(sockets).to.have.length(1);
    sinon.assert.calledWithExactly(callbacks.failed, 'realtime_resumption_unconfirmed');
  });

  it('does not resume from the spoken progress update of a thinking session', () => {
    session.close();
    startSession(true);
    const socket = sockets[0];
    ready();
    receive({ serverContent: { modelTurn: { parts: [] }, turnComplete: true, interactionStatus: 'IN_PROGRESS' } });
    receive({ sessionResumptionUpdate: { resumable: true, newHandle: 'mid-interaction' } });
    socket.events.emit('close', 1006);

    sinon.assert.calledWithExactly(callbacks.failed, 'realtime_resumption_unconfirmed');
    sinon.assert.calledOnce(callbacks.ready);
  });

  it('ignores stale socket events and repeated setup acknowledgements', () => {
    ready(); checkpoint(); receive({ goAway: {} }); ready();
    const calls = callbacks.event.callCount;
    receive({ error: { private: 'old socket' } }, 0);
    sockets[0].events.emit('close', 1008);
    expect(callbacks.event.callCount).to.equal(calls);
    receive({ setupComplete: {} });
    expect(callbacks.ready.callCount).to.equal(2);
    sinon.assert.notCalled(callbacks.failed);
  });

  it('rejects malformed JSON without exposing provider contents', () => {
    ready(); sockets[0].events.emit('message', Buffer.from('private broken JSON'));
    sinon.assert.calledWithExactly(callbacks.failed, 'realtime_invalid_provider_event');
  });

  it('bounds queued input and upstream backpressure', () => {
    ready(); receive({ goAway: {} });
    for (let i = 0; i < 3; i++) { if (!callbacks.failed.called) session.send({ realtimeInput: { text: 'x'.repeat(1024 * 1024) } }); }
    sinon.assert.calledWith(callbacks.failed, 'realtime_backpressure');
  });

  it('fails instead of retaining an over-sized frame', () => {
    session.send({ realtimeInput: { text: 'x'.repeat(2 * 1024 * 1024) } });
    sinon.assert.calledWith(callbacks.failed, 'realtime_input_limit');
  });

  it('enforces the initial setup deadline', async () => {
    session.close();
    const clock = sandbox.useFakeTimers();
    session = new GoogleRealtimeSession(setup, () => sockets[0].ws, callbacks);
    const rejected = session.opened.catch(error => error);
    session.start(); await clock.tickAsync(10001);
    expect(await rejected).to.be.instanceOf(Error);
    sinon.assert.calledWith(callbacks.failed, 'realtime_setup_timeout');
  });

  it('bounds upstream buffered bytes independently of the recovery queue', () => {
    ready();
    Object.defineProperty(sockets[0].ws, 'bufferedAmount', { value: 2 * 1024 * 1024 });
    session.send({ realtimeInput: { text: 'bounded' } });
    sinon.assert.calledWith(callbacks.failed, 'realtime_backpressure');
  });

  it('fails an unconfirmed GoAway drain after twenty seconds', async () => {
    ready();
    const clock = sandbox.useFakeTimers({ shouldClearNativeTimers: true });
    receive({ goAway: {} });
    await clock.tickAsync(20001);
    sinon.assert.calledWithExactly(callbacks.failed, 'realtime_resumption_unconfirmed');
    expect(sockets).to.have.lengthOf(1);
  });

  it('allows at most two replacement attempts', () => {
    ready(); checkpoint(); receive({ goAway: {} });
    sockets[1].events.emit('error', new Error('private error'));
    sockets[2].events.emit('close', 1006);
    expect(sockets).to.have.lengthOf(3);
    sinon.assert.calledWithExactly(callbacks.failed, 'realtime_reconnect_failed');
  });

  it('does not reuse an older handle when another response remains unfinished', () => {
    ready(); checkpoint(); session.send({ realtimeInput: { text: 'next' } });
    receive({ serverContent: { outputTranscription: { text: 'partial' } } });
    receive({ sessionResumptionUpdate: { resumable: true, newHandle: 'uncertain' } });
    sockets[0].events.emit('close', 1006);
    expect(sockets).to.have.lengthOf(1);
    sinon.assert.calledWithExactly(callbacks.failed, 'realtime_resumption_unconfirmed');
  });

  it('does not resurrect a call closed during recovery', () => {
    ready(); checkpoint(); receive({ goAway: {} }); session.close(); ready();
    expect(callbacks.ready.callCount).to.equal(1);
    sinon.assert.notCalled(callbacks.failed);
  });
});
