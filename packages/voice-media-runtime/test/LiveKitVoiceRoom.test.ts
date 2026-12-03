import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { LiveKitVoiceRoom, type LiveKitVoiceRoomDiagnostic } from '../src/LiveKitVoiceRoom.js';
import { TrackKind, TrackSource } from '@livekit/rtc-node';

// Hold the RTC sink to reproduce delivery bursts deterministically without a room/network.
function fixture() {
  const frames: Int16Array[] = [];
  const dropped: number[] = [];
  const release: Array<() => void> = [];
  let cleared = 0;
  const room: LiveKitVoiceRoom = Object.assign(Object.create(LiveKitVoiceRoom.prototype), {
    outputQueue: [],
    queuedBytes: 0,
    pumping: false,
    closed: false,
    outputMuted: false,
    events: { dropped: (samples: number) => dropped.push(samples), state: () => assert.fail('Unexpected RTC failure') },
    source: {
      captureFrame: (frame: { data: Int16Array }) => {
        frames.push(frame.data.slice());

        return new Promise<void>(resolve => release.push(resolve));
      },
      clearQueue: () => {
        cleared++;
      }
    },
  });

  const pcm = (value: number) => new Uint8Array(new Int16Array(12_000).fill(value).buffer);

  const next = async () => {
    release.shift()?.();

    await new Promise(resolve => setImmediate(resolve));
  };

  return {
    room,
    frames,
    dropped,
    pcm,
    next,
    cleared: () => cleared
  };
}

test('RTC immediately accepts a valid half-second frame and retains an ordered two-second burst', async () => {
  const s = fixture();

  for (let value = 1; value <= 5; value++)
    s.room.appendOutput(s.pcm(value));

  assert.equal(s.frames.length, 1, 'The first frame starts immediately');
  assert.deepEqual(s.dropped, []);

  for (let index = 0; index < 5; index++)
    await s.next();

  assert.equal(s.frames.length, 5);

  s.frames.forEach((frame, index) => assert(frame.every(sample => sample === index + 1), 'Original samples remain ordered'));
});

test('RTC sustained overload clears bounded stale backlog and still admits fresh audio', async () => {
  const s = fixture();

  for (let value = 1; value <= 6; value++)
    s.room.appendOutput(s.pcm(value));

  assert.deepEqual(s.dropped, [48_000]);
  assert.equal(s.cleared(), 1);

  await s.next();
  await s.next();

  assert.deepEqual(s.frames.map(frame => frame[0]), [1, 6]);
  assert.throws(() => s.room.appendOutput(new Uint8Array(24_002)), /Invalid assistant PCM/);
});

test('RTC output mute discards queued speech and repeated cleanup cannot replay it', async () => {
  const s = fixture();
  s.room.appendOutput(s.pcm(1));
  s.room.appendOutput(s.pcm(2));
  s.room.setOutputMuted(true);
  s.room.appendOutput(s.pcm(3));
  s.room.clearOutput();

  await s.next();

  assert.deepEqual(s.dropped, [12_000]);
  assert.deepEqual(s.frames.map(frame => frame[0]), [1]);

  s.room.setOutputMuted(false);
  s.room.appendOutput(s.pcm(4));

  await s.next();

  assert.deepEqual(s.frames.map(frame => frame[0]), [1, 4]);
});


function inputFixture() {
  const states: string[] = [];
  const diagnostics: LiveKitVoiceRoomDiagnostic[] = [];
  const subscriptions: boolean[] = [];
  let consumed = 0;
  let cancelled = 0;
  const reader = { cancel: async () => { cancelled++; } };
  const publications = new Map();
  const room = Object.assign(Object.create(LiveKitVoiceRoom.prototype), {
    options: { microphoneIdentity: 'caller', microphoneTrack: 'microphone' },
    room: { remoteParticipants: new Map([['caller', { identity: 'caller', trackPublications: publications }]]) },
    events: { state: (state: string) => states.push(state), diagnostic: (value: LiveKitVoiceRoomDiagnostic) => diagnostics.push(value) },
    transportConnected: false,
    diagnosticCount: 0,
    outputQueue: [],
    queuedBytes: 0,
    source: { clearQueue: () => { } },
    closed: false,
    reader: undefined as object | undefined,
    microphoneSid: undefined as string | undefined,
    consume: (_track: object, publication: { sid: string }) => {
      consumed++;
      room.reader = reader;
      room.microphoneSid = publication.sid;

      return Promise.resolve();
    },
  });
  const publication = {
    sid: 'microphone-one',
    name: 'microphone',
    kind: TrackKind.KIND_AUDIO,
    source: TrackSource.SOURCE_MICROPHONE,
    subscribed: true,
    setSubscribed: (subscribed: boolean) => subscriptions.push(subscribed),
  };

  publications.set(publication.sid, publication);

  return {
    room,
    publication,
    states,
    diagnostics,
    subscriptions,
    publications,
    consumed: () => consumed,
    cancelled: () => cancelled
  };
}

test('room transport alone cannot announce a ready microphone path', () => {
  const f = inputFixture();
  f.room.reportInputReady();
  f.room.transportConnected = true;
  f.room.reportInputReady();
  f.room.microphoneSid = 'microphone-one';
  f.room.reportInputReady();
  assert.deepEqual(f.states, []);

  f.room.reader = {};
  f.room.reportInputReady();
  assert.deepEqual(f.states, ['connected']);
});

test('only the admitted microphone subscription completes room readiness', () => {
  const f = inputFixture();
  f.room.transportConnected = true;
  f.room.onTrackSubscribed({}, f.publication, { identity: 'foreign' });
  assert.equal(f.consumed(), 0);
  assert.deepEqual(f.states, []);
  assert.deepEqual(f.subscriptions, [false]);

  f.room.onTrackSubscribed({}, f.publication, { identity: 'caller' });
  assert.equal(f.consumed(), 1);
  assert.deepEqual(f.states, ['connected']);
});

test('duplicate subscription keeps the current microphone while a different track is rejected', () => {
  const f = inputFixture();
  f.room.transportConnected = true;
  f.room.onTrackSubscribed({}, f.publication, { identity: 'caller' });
  f.room.onTrackSubscribed({}, f.publication, { identity: 'caller' });
  assert.equal(f.consumed(), 1);
  assert.deepEqual(f.subscriptions, []);

  f.room.onTrackSubscribed({}, { ...f.publication, sid: 'different' }, { identity: 'caller' });
  assert.equal(f.consumed(), 1);
  assert.deepEqual(f.subscriptions, [false]);
});

test('reconnecting or closing cannot report an already subscribed track as ready', () => {
  const f = inputFixture();
  f.room.onTrackSubscribed({}, f.publication, { identity: 'caller' });
  assert.deepEqual(f.states, []);
  f.room.transportConnected = true;
  f.room.reportInputReady();
  assert.deepEqual(f.states, ['connected']);

  f.room.transportConnected = false;
  f.room.reportInputReady();
  f.room.closed = true;
  f.room.transportConnected = true;
  f.room.reportInputReady();
  f.room.onTrackSubscribed({}, f.publication, { identity: 'caller' });
  assert.deepEqual(f.states, ['connected']);
  assert.deepEqual(f.subscriptions, [false]);
});


test('microphone withdrawal gates input and releases only its current reader', async () => {
  const f = inputFixture();
  f.room.transportConnected = true;
  f.room.onTrackSubscribed({}, f.publication, { identity: 'caller' });
  f.room.onTrackUnsubscribed({ sid: 'different' });
  assert.equal(f.cancelled(), 0);

  f.room.onTrackUnsubscribed(f.publication);
  assert.equal(f.cancelled(), 1);
  assert.equal(f.room.reader, undefined);
  assert.equal(f.room.microphoneSid, undefined);
  assert.deepEqual(f.states, ['connected', 'reconnecting']);
  f.room.reportInputReady();
  assert.deepEqual(f.states, ['connected', 'reconnecting']);
});

test('reconnect cannot report a stale subscription absent from the current room', () => {
  const f = inputFixture();
  f.room.onTrackSubscribed({}, f.publication, { identity: 'caller' });
  f.room.transportConnected = true;
  f.publication.subscribed = false;
  f.room.reportInputReady();
  f.publications.clear();
  f.room.reportInputReady();
  assert.deepEqual(f.states, []);
});

test('room diagnostics distinguish transport reconnect from admitted microphone withdrawal', () => {
  const f = inputFixture();

  f.room.transportConnected = true;
  f.room.onTrackSubscribed({}, f.publication, { identity: 'caller' });
  f.room.onTransportReconnecting();
  f.room.onTransportReconnected();
  f.publication.subscribed = false;
  f.room.onTrackUnsubscribed(f.publication);
  f.room.onTransportDisconnected(7);

  assert.deepEqual(f.states, ['connected', 'reconnecting', 'connected', 'reconnecting', 'disconnected']);

  const reconnect = f.diagnostics.find(value => value.reason === 'transport_reconnecting')!;

  assert.equal(reconnect.transportConnected, false);
  assert.equal(reconnect.microphonePresent, true);
  assert.equal(reconnect.expectedSubscription, true);

  const withdrawal = f.diagnostics.find(value => value.reason === 'microphone_unsubscribed')!;

  assert.equal(withdrawal.transportConnected, true);
  assert.equal(withdrawal.microphonePresent, false);
  assert.equal(withdrawal.readerPresent, false);
  assert.equal(withdrawal.expectedPublicationPresent, true);
  assert.equal(withdrawal.expectedSubscription, false);
  assert.equal(f.diagnostics.find(value => value.reason === 'transport_disconnected')?.disconnectCode, 7);

  for (const secret of ['caller', 'microphone-one', 'microphoneTrack', 'token', 'url'])
    assert.equal(JSON.stringify(f.diagnostics.map(value => Object.values(value))).includes(secret), false);
  for (const value of f.diagnostics)
    for (const key of ['microphoneTrack', 'token', 'url'])
      assert.equal(Object.hasOwn(value, key), false);
});

test('readiness diagnostics preserve gates, suppress repeated stages and remain bounded', () => {
  const f = inputFixture();

  f.room.reportInputReady();
  f.room.reportInputReady();
  f.room.transportConnected = true;
  f.room.reportInputReady();
  f.room.microphoneSid = f.publication.sid;
  f.room.reportInputReady();
  f.room.reader = {};
  f.publication.subscribed = false;
  f.room.reportInputReady();
  f.publication.subscribed = true;
  f.room.reportInputReady();

  assert.deepEqual(f.diagnostics.map(value => value.status), ['transport', 'microphone', 'reader', 'subscription', 'ready']);
  assert.deepEqual(f.states, ['connected']);

  for (let index = 0; index < 100; index++)
    f.room.onTransportReconnecting();

  assert.equal(f.diagnostics.length, 64);
  assert.equal(f.states.length, 101, 'Diagnostic capacity does not suppress mandatory state transitions');
});

test('throwing optional room observer cannot alter state transitions or subscription readiness', () => {
  const f = inputFixture();

  f.room.events.diagnostic = () => {
    throw new Error('PRIVATE_OBSERVER_ERROR');
  };
  f.room.transportConnected = true;
  f.room.onTrackSubscribed({}, f.publication, { identity: 'caller' });
  f.room.onTransportReconnecting();
  f.room.onTransportReconnected();
  f.room.onTrackUnsubscribed(f.publication);
  f.room.onTransportDisconnected(8);

  assert.deepEqual(f.states, ['connected', 'reconnecting', 'connected', 'reconnecting', 'disconnected']);
  assert.equal(f.cancelled(), 1);
  assert.equal(f.room.reader, undefined);
});

test('room diagnostics omit invalid SDK disconnect codes without changing disconnection', () => {
  const f = inputFixture();

  for (const reason of [-1, Infinity, 65536])
    f.room.onTransportDisconnected(reason);

  assert(f.diagnostics.every(value => value.disconnectCode === undefined));

  assert.deepEqual(f.states, ['disconnected', 'disconnected', 'disconnected']);
});

test('room diagnostics bind expected and actual tuples using hashes without changing gates', () => {
  const f = inputFixture();

  f.room.options.room = 'PRIVATE_EXPECTED_ROOM';
  f.room.options.identity = 'PRIVATE_EXPECTED_WORKER';
  f.room.room.name = 'PRIVATE_ACTUAL_ROOM';
  f.room.room.localParticipant = { identity: 'PRIVATE_ACTUAL_WORKER' };
  f.room.onTransportReconnecting();

  const value = f.diagnostics[0];
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');

  assert.equal(value.expectedRoomHash, hash('PRIVATE_EXPECTED_ROOM'));
  assert.equal(value.actualRoomHash, hash('PRIVATE_ACTUAL_ROOM'));
  assert.equal(value.expectedMicrophoneIdentityHash, hash('caller'));
  assert.equal(value.microphoneTrackHash, hash('microphone'));
  assert.equal(value.expectedLocalParticipantIdentityHash, hash('PRIVATE_EXPECTED_WORKER'));
  assert.equal(value.actualLocalParticipantIdentityHash, hash('PRIVATE_ACTUAL_WORKER'));
  assert.equal(JSON.stringify(value).includes('PRIVATE_'), false);
  assert.deepEqual(f.states, ['reconnecting']);
});

test('throwing SDK tuple accessor cannot interrupt mandatory room state', () => {
  const f = inputFixture();

  Object.defineProperty(f.room.room, 'name', {
    get() {
      throw new Error('PRIVATE_SDK_ACCESSOR');
    }
  });
  f.room.onTransportReconnecting();

  assert.deepEqual(f.states, ['reconnecting']);
  assert.equal(f.room.transportConnected, false);
  assert.equal(f.diagnostics.length, 0);
});

test('throwing observer accessor cannot interrupt mandatory room transitions', () => {
  const f = inputFixture();

  Object.defineProperty(f.room.events, 'diagnostic', {
    get() {
      throw new Error('PRIVATE_ACCESSOR_ERROR');
    }
  });
  f.room.transportConnected = true;
  f.room.onTrackSubscribed({}, f.publication, { identity: 'caller' });
  f.room.onTransportReconnecting();
  f.room.onTransportReconnected();
  f.room.onTrackUnsubscribed(f.publication);
  f.room.onTransportDisconnected(7);

  assert.deepEqual(f.states, ['connected', 'reconnecting', 'connected', 'reconnecting', 'disconnected']);
});
