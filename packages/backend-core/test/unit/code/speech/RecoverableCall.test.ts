import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { AudioSink } from '../../../../src/infrastructure/code/speech/archive/CallEvents.js';
import { recoverableCall } from '../../../../src/infrastructure/code/speech/RecoverableCall.js';

const speech = Buffer.from([0, 22, 0, 20]);

async function fixture(canRefresh?: () => boolean) {
  const clock = sinon.useFakeTimers();
  const sink = {
    ready: sinon.spy(),
    interrupt: sinon.spy(),
    sound: sinon.spy(),
    transcript: sinon.spy(),
    end: sinon.spy(),
  };
  const streams: AudioSink[] = [];
  const outputs = () => ({
    canRefresh,
    write: sinon.spy(),
    text: sinon.spy(),
    notify: sinon.spy(),
    close: sinon.spy(),
  });
  const connections: ReturnType<typeof outputs>[] = [];
  const call = await recoverableCall(sink, async (events, current) => {
    assert(current());
    streams.push(events);
    const connection = outputs();
    connections.push(connection);
    return connection;
  });
  const first = streams[0];
  first.ready();
  clock.tick(10_000);
  return { clock, sink, streams, call, first, connections };
}

describe('Code provider connection recovery', () => {
  afterEach(() => sinon.restore());

  it('renews an idle Muse question only at a silent boundary and paces new speech', async () => {
    let safe = false;
    const { clock, call, streams, connections, sink } = await fixture(() => safe);
    const silence = Buffer.alloc(4800);
    const word = Buffer.alloc(4800, 12);
    try {
      clock.tick(9 * 60_000);
      call.write(silence);
      safe = true;
      call.write(word);
      call.write(silence);
      sinon.assert.notCalled(connections[0].close);

      clock.tick(4 * 60_000);
      call.write(silence);
      call.write(word);
      call.write(word);
      await clock.tickAsync(1);
      sinon.assert.calledOnce(connections[0].close);
      streams[1].ready();
      sinon.assert.calledOnceWithExactly(connections[1].write, silence);
      await clock.tickAsync(99);
      sinon.assert.calledOnce(connections[1].write);
      await clock.tickAsync(101);
      assert.deepEqual(connections[1].write.args, [[silence], [word], [word]]);
      sinon.assert.calledOnce(sink.ready);
      sinon.assert.notCalled(sink.end);
    } finally {
      call.close();
      clock.restore();
    }
  });

  it('retains only new inputs and ignores callbacks from a lost transport', async () => {
    const { first, call, clock, sink, streams, connections } = await fixture();
    call.text!('Earlier request');
    clock.tick(10_000);
    first.transportLost!();
    first.end(true);
    first.transcript('user', 'Old instruction');
    first.sound(speech);
    call.write(speech);
    call.notify!('New status');
    call.text!('New request');
    await clock.tickAsync(1000);

    sinon.assert.calledOnce(connections[0].close);
    const next = connections[1];
    sinon.assert.notCalled(next.write);
    streams[1].ready();
    streams[1].ready();
    sinon.assert.calledOnceWithExactly(next.write, speech);
    sinon.assert.calledOnceWithExactly(next.notify, 'New status');
    sinon.assert.calledOnceWithExactly(next.text, 'New request');
    sinon.assert.callOrder(next.write, next.notify, next.text);
    sinon.assert.calledOnce(sink.ready);
    sinon.assert.notCalled(sink.end);
    sinon.assert.notCalled(sink.sound);
    sinon.assert.notCalled(sink.transcript);

    clock.tick(12_000);
    streams[1].transportLost!();
    sinon.assert.calledOnceWithExactly(sink.end, true);
    sinon.assert.calledOnce(next.close);
    assert.equal(clock.countTimers(), 0);
  });

  it('paces a slow handshake backlog and keeps subsequent commands in order', async () => {
    const { first, call, clock, streams, connections } = await fixture();
    first.transportLost!();
    await clock.tickAsync(1500);
    for (let index = 1; index <= 40; index++) call.write(Buffer.alloc(4800, index));
    streams[1].ready();
    const next = connections[1];
    assert.equal(next.write.callCount, 4);
    call.text!('After audio');
    call.write(speech);
    await clock.tickAsync(800);
    assert.deepEqual(
      next.write
        .getCalls()
        .slice(0, 40)
        .map((c) => c.args[0][0]),
      Array.from({ length: 40 }, (_, i) => i + 1),
    );
    assert.ok(next.write.getCall(39).calledBefore(next.text.firstCall));
    assert.ok(next.text.firstCall.calledBefore(next.write.getCall(40)));
    assert.equal(clock.countTimers(), 0);
  });

  it('abandons the remaining backlog on hangup and archives late captions without delegation', async () => {
    const { first, call, clock, sink, streams, connections } = await fixture();
    first.transportLost!();
    await clock.tickAsync(1500);
    for (let i = 0; i < 10; i++) call.write(Buffer.alloc(4800));
    const next = connections[1];
    next.close = sinon.spy(() => streams[1].transcript('user', 'Code task'));
    streams[1].ready();
    call.close();
    await clock.tickAsync(1000);
    assert.equal(next.write.callCount, 4);
    sinon.assert.calledOnceWithExactly(sink.transcript, 'user', 'Code task', {
      at: 11500,
      archiveOnly: true,
    });
    assert.equal(clock.countTimers(), 0);
  });

  it('cancels the scheduled replacement on hangup', async () => {
    const { first, call, clock, sink, connections } = await fixture();
    first.transportLost!();
    call.close();
    await clock.tickAsync(20_000);
    assert.equal(connections.length, 1);
    sinon.assert.notCalled(sink.end);
    assert.equal(clock.countTimers(), 0);
  });

  for (const cause of ['mic', 'playback', 'directive', 'provider error', 'hangup']) {
    it('never replaces the call after ' + cause, async () => {
      const { first, call, clock, sink, connections } = await fixture();
      if (cause === 'mic') call.write(speech);
      if (cause === 'playback') first.sound(speech);
      if (cause === 'directive') call.text!('Change the task');
      if (cause === 'provider error' || cause === 'hangup') first.end(cause === 'provider error');
      else first.transportLost!();
      await clock.tickAsync(20_000);
      assert.equal(connections.length, 1);
      sinon.assert.calledOnce(sink.end);
      assert.equal(sink.end.firstCall.args[0], cause !== 'hangup');
      assert.equal(clock.countTimers(), 0);
    });
  }

  it('fails closed on excess input or an unresponsive replacement', async () => {
    const { first, call, clock, sink, connections } = await fixture();
    first.transportLost!();
    await clock.tickAsync(1500);
    call.write(Buffer.alloc(480_002));
    sinon.assert.notCalled(connections[1].write);
    sinon.assert.calledOnceWithExactly(sink.end, true);
    assert.equal(clock.countTimers(), 0);
  });

  it('expires a replacement without a handshake and ignores late provider events', async () => {
    const { first, clock, sink, streams } = await fixture();
    first.transportLost!();
    await clock.tickAsync(16_000);
    streams[1].ready();
    streams[1].transcript('user', 'Old instruction');
    sinon.assert.notCalled(sink.transcript);
    sinon.assert.calledOnceWithExactly(sink.end, true);
    sinon.assert.calledOnce(sink.ready);
    assert.equal(clock.countTimers(), 0);
  });
});
