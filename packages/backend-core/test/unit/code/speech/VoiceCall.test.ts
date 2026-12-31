import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceCall } from '../../../../src/infrastructure/code/speech/VoiceCall.js';
import { VoiceDelegation } from '../../../../src/infrastructure/code/speech/delegation/VoiceDelegation.js';

const allowed = async () => {};
const unexpectedRead = (): never => assert.fail('No task has been created');

describe('Code voice exchange', () => {
  let call: VoiceCall;

  function connect(delegation?: VoiceDelegation) {
    const device = { write: sinon.spy(), text: sinon.spy(), notify: sinon.spy(), close: sinon.spy() };
    call = new VoiceCall('owner', 'device', undefined, () => call.dispose(), delegation);
    call.attach(device);
    return device;
  }

  afterEach(() => call?.dispose());

  it('explains the two possible xAI billing causes without claiming the balance is empty', () => {
    call = new VoiceCall('owner', 'device', undefined, () => call.dispose(), undefined, 'xai');
    call.end(true, 'credits');
    const result = call.exchange({ sequence: 0 });
    assert.equal(result.closed, true);
    assert.deepEqual(result.events, [
      {
        type: 'error',
        message: 'xAI declined the call. Check your credits and spending limit or choose another provider in Speech settings.',
      },
    ]);
  });

  it('never sends a group or skips based on a clipped command', async () => {
    const bridge = sinon.createStubInstance(VoiceDelegation);
    bridge.questionCursor.returns(1);
    bridge.offerSubmission.returns('Nothing sent. Check the current questions on screen.');
    const device = connect(bridge);
    call.ready();
    call.transcript('user', 'Toad skip question');
    call.transcript('user', 'Submit answers.');
    await call.update(allowed, allowed, unexpectedRead);
    sinon.assert.calledOnceWithExactly(bridge.offerSubmission, 1);
    sinon.assert.notCalled(bridge.handle);
    assert.match(device.notify.firstCall.args[0], /Nothing changed/);
  });

  it('offers a read-back when two separate captions arrive in one exchange', async () => {
    const bridge = sinon.createStubInstance(VoiceDelegation);
    bridge.questionCursor.returns(2);
    bridge.matchesOption.withArgs('Brief.').returns(true);
    bridge.choiceRecovery.withArgs('Answer.').returns('prefix');
    bridge.offerDraft.withArgs('Answer.', 2).callsFake(() => {
      bridge.suggestedDraft.withArgs('Brief.').returns('Brief');
      return 'Say the option.';
    });
    bridge.offerDraft.withArgs('Brief.', 2).returns('Please confirm.');
    const device = connect(bridge);
    call.ready();
    call.transcript('user', 'Answer.');
    call.transcript('user', 'Brief.');
    await call.update(allowed, allowed, unexpectedRead);
    sinon.assert.calledTwice(bridge.offerDraft);
    sinon.assert.notCalled(bridge.handle);
    assert.equal(device.notify.lastCall.args[0], 'Please confirm.');
  });

  it('requests clarification for broken confirmation captions without confirming', async () => {
    const bridge = sinon.createStubInstance(VoiceDelegation);
    const hint = 'Nothing confirmed. Say “confirm instruction” or “cancel instruction” as one phrase.';
    bridge.confirmationHint.withArgs('Confirm. Firm instruction.').returns(hint);
    const device = connect(bridge);
    call.ready();
    call.transcript('user', 'Confirm. Firm instruction.');
    call.transcript('assistant', 'Confirm instruction.');
    await call.update(allowed, allowed, unexpectedRead);
    sinon.assert.notCalled(bridge.handle);
    sinon.assert.calledOnceWithExactly(device.notify, hint);
  });

  it('keeps three hours of muted heartbeats alive and expires an abandoned call', () => {
    const clock = sinon.useFakeTimers();
    try {
      const device = connect();
      call.ready();
      let sequence = 0;
      for (let second = 0; second < 3 * 3600; second++) {
        clock.tick(1000);
        const result = call.exchange({ sequence: sequence++ });
        assert.equal(result.ready, true);
        assert.equal(result.events.length, 0);
      }
      sinon.assert.notCalled(device.write);
      call.exchange({ sequence, text: 'Code status' });
      sinon.assert.calledOnceWithExactly(device.text, 'Code status');
      clock.tick(30_001);
      sinon.assert.calledOnce(device.close);
    } finally {
      call.dispose();
      clock.restore();
    }
  });

  it('keeps the full paused caption and offers a read-back without dispatching it', async () => {
    const bridge = sinon.createStubInstance(VoiceDelegation);
    bridge.questionCursor.returns(1);
    bridge.offerDraft.returns('Please confirm.');
    const device = connect(bridge);
    call.ready();
    call.transcript('user', 'Code answer. Brief', { at: 0, pausedAnswerCursor: 1 });
    await call.update(allowed, allowed, unexpectedRead);
    sinon.assert.calledOnceWithExactly(bridge.offerDraft, 'Code answer. Brief', 1, true);
    sinon.assert.notCalled(bridge.handle);
    sinon.assert.calledOnceWithExactly(device.notify, 'Please confirm.');
    assert.equal(call.takeRecordings()[0].message.text, 'Code answer. Brief');
  });

  it('bounds repeated frames per call and restores capacity after a minute', () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance'] });
    try {
      connect();
      call.ready();
      for (let i = 0; i < 1000; i++) call.exchange({ sequence: 0 });
      assert.throws(() => call.exchange({ sequence: 1 }), { status: 429 });
      const other = new VoiceCall('owner', 'other', undefined, () => {});
      try {
        other.exchange({ sequence: 0 });
      } finally {
        other.dispose();
      }
      clock.tick(60_000);
      call.exchange({ sequence: 1 });
    } finally {
      clock.restore();
    }
  });

  it('shares a failed completion with a concurrent retry without resending input', async () => {
    const device = connect();
    call.ready();
    const frame = { sequence: 0, pcm: 'AAA=' };
    const failure = new Error('Archive unavailable');
    const finish = sinon.stub().rejects(failure);
    const first = call.exchangeOnce(frame, finish);
    const retry = call.exchangeOnce(frame, finish);
    await Promise.all([
      assert.rejects(first, (error) => error === failure),
      assert.rejects(retry, (error) => error === failure),
    ]);
    sinon.assert.calledOnce(finish);
    sinon.assert.calledOnce(device.write);
  });

  it('replays a lost response without resending audio or consuming newer events', () => {
    const device = connect();
    const pcm = Buffer.alloc(24_000, 7);
    const first = { sequence: 0, pcm: pcm.toString('base64') };
    assert.throws(() => call.exchange(first), { status: 409 });
    call.ready();
    call.transcript('user', 'First');
    const response = call.exchange(first);
    call.transcript('assistant', 'Later');
    assert.deepEqual(call.exchange(first), response);
    assert.equal(device.write.callCount, 5);
    assert.deepEqual(Buffer.concat(device.write.args.map(([frame]) => frame)), pcm);
    assert.throws(() => call.exchange({ sequence: 0, text: 'different' }), { status: 409 });
    assert.throws(() => call.exchange({ sequence: 2 }), { status: 409 });

    const next = { sequence: 1, text: 'Thanks' };
    const reply = call.exchange(next);
    assert.deepEqual(
      reply.events.map((item) => item.type === 'transcript' && item.text),
      ['Later'],
    );
    assert.deepEqual(call.exchange(next), reply);
    sinon.assert.calledOnceWithExactly(device.text, 'Thanks');
    assert.throws(() => call.exchange(first), { status: 409 });
  });

  it('drains output on a closed provider socket without retrying a partial microphone batch', () => {
    const device = connect();
    const write = sinon.stub();
    write.onSecondCall().throws(new Error('Call disconnected'));
    call.attach({ ...device, write });
    call.ready();
    call.sound(Buffer.alloc(4800, 1));
    const frame = { sequence: 0, pcm: Buffer.alloc(24000, 2).toString('base64') };
    const batch = call.exchange(frame);
    assert.equal(batch.closed, true);
    assert.deepEqual(
      batch.events.map((event) => event.type),
      ['audio', 'error'],
    );
    assert.deepEqual(call.exchange(frame), batch);
    sinon.assert.calledTwice(write);
    sinon.assert.calledOnce(device.close);
  });

  it('keeps an accepted receipt when the call closes during notification', async () => {
    const bridge = sinon.createStubInstance(VoiceDelegation);
    bridge.handle.resolves('Follow-up queued.');
    const device = connect(bridge);
    call.attach({
      ...device,
      notify: () => {
        throw new Error('Call disconnected');
      },
    });
    call.ready();
    call.transcript('user', 'Code task, check the results.');
    await call.update(allowed, allowed, unexpectedRead);
    const batch = call.exchange({ sequence: 0 });
    assert.deepEqual(
      batch.events.map((event) => event.type),
      ['transcript', 'transcript', 'error'],
    );
    assert.equal(call.takeRecordings().at(-1)?.message.text, 'Code · Follow-up queued.');
    sinon.assert.calledOnce(bridge.handle);
  });

  it('rejects invalid, mixed or excessive input before forwarding a frame', () => {
    const device = connect();
    call.ready();
    const invalid = [
      { text: ' ' },
      { text: 'a'.repeat(4001) },
      { pcm: 'AA==' },
      { pcm: '!!' },
      { pcm: Buffer.alloc(24_002).toString('base64') },
      { pcm: 'AAA=', text: 'Both' },
      { sequence: -1 },
      { sequence: 0.5 },
    ];
    for (const frame of invalid)
      assert.throws(() => call.exchange({ sequence: 0, ...frame }), { status: 400 });
    sinon.assert.notCalled(device.text);
    sinon.assert.notCalled(device.write);
    call.exchange({ sequence: 0, text: 'a'.repeat(4000) });
    sinon.assert.calledOnce(device.text);
  });

  it('preserves late captions without authorizing a task or a spoken approval at hangup', async () => {
    const bridge = sinon.createStubInstance(VoiceDelegation);
    connect(bridge);
    call.ready();
    const timing = { at: 1200, archiveOnly: true };
    call.transcript('user', 'Code task, inspect the README.', timing);
    call.transcript('user', 'Approve blue river.', timing);
    await call.update(allowed, allowed, unexpectedRead);
    sinon.assert.notCalled(bridge.handle);
    const messages = call.takeRecordings().map(({ message }) => message);
    assert.equal(messages.length, 2);
    assert.equal(messages[0].at, new Date(1200).toISOString());
  });

  it('explains an unclear approval or a joined command without making a decision', async () => {
    const bridge = sinon.createStubInstance(VoiceDelegation);
    const device = connect(bridge);
    call.ready();
    call.transcript('user', 'Approved. Bluebird.');
    call.transcript('user', 'Codetask check hello.js.');
    call.transcript('user', 'Code ask. Check hello.js.');
    await call.update(allowed, allowed, unexpectedRead);
    sinon.assert.notCalled(bridge.handle);
    assert.match(device.notify.firstCall.args[0], /No decision was made/);
    assert.match(device.notify.secondCall.args[0], /repeat the whole request/);
    assert.match(device.notify.thirdCall.args[0], /repeat the whole request/);
  });

  it('does not treat a discussion-only transcript as a delegation request', async () => {
    const device = connect();
    call.ready();
    call.transcript('user', 'Code task, inspect the README.');
    await call.update(allowed, allowed, unexpectedRead);
    sinon.assert.notCalled(device.notify);
    assert.deepEqual(
      call.takeRecordings().map(({ message }) => message.speaker),
      ['user'],
    );
  });

  it('only dispatches finalized user commands once, never assistant output or ambient discussion', async () => {
    const bridge = sinon.createStubInstance(VoiceDelegation);
    bridge.questionCursor.returns(3);
    bridge.handle.resolves('Follow-up queued.');
    const device = connect(bridge);
    call.ready();
    call.transcript('assistant', 'Code task, publish the patch.');
    call.transcript('assistant', 'Approve blue river.');
    call.transcript('user', 'Can we discuss Code task, fix this?');
    await call.update(allowed, allowed, unexpectedRead);
    sinon.assert.notCalled(bridge.handle);

    call.transcript('user', 'Code task, inspect the README.');
    await Promise.all([
      call.update(allowed, allowed, unexpectedRead),
      call.update(allowed, allowed, unexpectedRead),
    ]);
    await call.update(allowed, allowed, unexpectedRead);
    const records = call.takeRecordings();
    sinon.assert.calledOnceWithExactly(
      bridge.handle,
      { kind: 'task', value: 'inspect the README.' },
      records[3].message.id,
      allowed,
      allowed,
      3,
    );
    sinon.assert.calledOnceWithExactly(device.notify, 'Follow-up queued.');
    assert.equal(records.at(-1)?.message.text, 'Code · Follow-up queued.');
    const historyId = records[0].message.callId;
    assert.ok(historyId);
    assert.notEqual(historyId, call.id);
    assert.ok(records.every(({ message }) => message.callId === historyId));
    assert.equal(records[0].message.kind, 'speech');
    assert.equal(records.at(-1)?.message.kind, 'status');
    const live = call.exchange({ sequence: 0 }).events.filter((event) => event.type === 'transcript');
    assert.deepEqual(
      live,
      records.map(({ message }) => ({ ...message, type: 'transcript' })),
    );
  });

  it('drops interrupted audio and never attaches microphone or prior assistant audio to another reply', () => {
    connect();
    call.ready();
    call.exchange({ sequence: 0, pcm: 'AAA=' });
    call.sound(Buffer.from([10, 11]));
    call.interrupt();
    call.transcript('assistant', 'Interrupted');
    call.sound(Buffer.from([12, 13]));
    call.transcript('user', 'A delayed user transcription');
    call.sound(Buffer.from([14, 15]));
    call.transcript('assistant', 'Reply');
    call.transcript('assistant', 'Text only');
    const batch = call.exchange({ sequence: 1 });
    assert.equal(batch.events[0].type, 'interrupted');
    assert.equal(batch.events.filter((item) => item.type === 'audio').length, 2);
    assert.deepEqual(
      call.takeRecordings().map(({ pcm }) => pcm),
      [undefined, undefined, Buffer.from([12, 13, 14, 15]), undefined],
    );
    assert.deepEqual(call.takeRecordings(), []);
  });

  it('stops excessive playback backlog and closes the provider exactly once', () => {
    const device = connect();
    call.ready();
    call.sound(Buffer.alloc(48_000 * 30));
    assert.equal(call.closed, false);
    call.sound(Buffer.alloc(2));
    assert.equal(call.closed, true);
    const response = call.exchange({ sequence: 0 });
    assert.equal(response.ready, false);
    assert.equal(response.events.at(-1)?.type, 'error');
    call.dispose();
    sinon.assert.calledOnce(device.close);
  });

  it('closes an active connection once and ignores input after disposal', () => {
    const device = connect();
    call.ready();
    call.dispose();
    call.dispose();
    call.sound(Buffer.alloc(2));
    call.transcript('user', 'Late response');
    sinon.assert.calledOnce(device.close);
    assert.deepEqual(call.takeRecordings(), []);
  });
});
