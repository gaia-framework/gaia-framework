import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choose, bytes, preferences, savePreferences } from '../src/speech/settings/Preferences.ts';
import { isTaskStatus, transcriptGroups, transcriptText } from '../src/speech/transcript/mergeTranscript.ts';
import { CodeSpeechClient } from '../../../packages/code-preview-client/src/speech/CodeSpeechClient.ts';
import { VoiceSession } from '../src/speech/VoiceSession.ts';
import { inputLevel } from '../src/speech/audio/Microphone.ts';
import { exchangeFrame } from '../src/speech/audio/exchangeFrame.ts';
import { canLoadCallHistory, transcriptPage } from '../src/speech/transcript/transcriptPage.ts';

test('call history waits for the catalog and respects a disabled speech service', async () => {
  const requests: string[] = [];
  const api = new CodeSpeechClient(async (path) => {
    requests.push(path);
    return { account: 'QA', tts: [], calls: [], historyEnabled: false };
  });

  assert.equal(canLoadCallHistory(), false);
  const options = await api.options();
  assert.equal(canLoadCallHistory(options), false);
  assert.deepEqual(requests, ['/code/speech']);
});

test('archived calls are still available on older hosts and without active voice models', () => {
  const empty = { tts: [], calls: [] };
  assert.equal(canLoadCallHistory(empty), true);
  assert.equal(canLoadCallHistory({ ...empty, historyEnabled: true }), true);
});

test('legacy voice archives stay navigable in both directions without rendering the whole call', () => {
  const messages = Array.from({ length: 100003 }, (_, i) => ({
    id: String(i),
    speaker: 'user' as const,
    text: 'Test',
    at: '2026-01-01T00:00:00Z',
  }));
  let index = 0;
  let end = messages.length;
  while (end > 0) {
    const page = transcriptPage({ messages }, index);
    assert.equal(page.messages.length, Math.min(end, 80));
    assert.equal(page.messages.at(-1), messages[end - 1]);
    assert.equal(!!page.after, index > 0);
    end -= page.messages.length;
    assert.equal(!!page.before, end > 0);
    index++;
  }
  for (let i = index - 1; i >= 0; i--) {
    const page = transcriptPage({ messages }, i);
    assert.equal(page.messages[0], messages[end]);
    end += page.messages.length;
  }
  assert.equal(end, messages.length);
  const server = { before: 'older', messages: messages.slice(-80) };
  assert.equal(transcriptPage(server, 1), server);
});

test('a brief outage retries only the identical exchange, then clears the reconnect notice', async () => {
  const frame = { id: 'call', sequence: 17003, text: 'Code submit answers' };
  const accepted = { ready: true, closed: false, events: [] };
  const notices: boolean[] = [];
  const errors = [new TypeError('Failed to fetch'), Object.assign(new Error(), { status: 503 })];
  let sent = 0;

  const api: Pick<CodeSpeechClient, 'exchange'> = {
    async exchange(body) {
      assert.equal(body, frame);
      sent++;
      if (errors.length) throw errors.shift();
      return accepted;
    },
  };

  const reply = await exchangeFrame(api, frame, new AbortController().signal, (value) => notices.push(value));
  assert.equal(reply, accepted);
  assert.equal(sent, 3);
  assert.deepEqual(notices, [true, false]);
});

test('authorization, sequence, rate limit and closed-call errors are final', async () => {
  for (const status of [400, 401, 403, 409, 410, 429]) {
    const failure = Object.assign(new Error(), { status });
    let sent = 0;
    const api = new CodeSpeechClient(async () => {
      sent++;
      throw failure;
    });

    const frame = { id: 'call', sequence: 7, pcm: 'AAAA' };
    await assert.rejects(exchangeFrame(api, frame, new AbortController().signal), failure);
    assert.equal(sent, 1);
  }
});

test('hangup during the retry delay cancels pending audio delivery', async () => {
  const controller = new AbortController();
  let sent = 0;
  const api = new CodeSpeechClient(async () => {
    sent++;
    throw new DOMException('Timeout', 'TimeoutError');
  });
  const frame = { id: 'call', sequence: 8, pcm: 'AAAA' };

  await assert.rejects(
    exchangeFrame(api, frame, controller.signal, () => queueMicrotask(() => controller.abort())),
    { name: 'AbortError' },
  );
  assert.equal(sent, 1);
});

test('microphone level measures a block without changing its audio or mistaking silence for speech', () => {
  assert.equal(inputLevel(new Int16Array()), 0);
  assert.equal(inputLevel(new Int16Array(2400)), 0);
  assert.equal(inputLevel(Int16Array.of(3, -3)), 0);
  assert.equal(inputLevel(Int16Array.of(32767, -32768)), 1);

  const quiet = Int16Array.of(-128, 128);
  const before = quiet.slice();
  const level = inputLevel(quiet);

  assert.ok(level > 0 && level < inputLevel(Int16Array.of(2048, -2048)));
  assert.deepEqual(quiet, before);
});

test('mute followed by unmute invalidates an unacknowledged microphone frame', async () => {
  const frame = { id: 'call', sequence: 34, pcm: 'AAAA' };
  let generation = 1;
  let sent = 0;
  const api = new CodeSpeechClient(async () => {
    sent++;
    throw Object.assign(new Error(), { status: 502 });
  });

  await assert.rejects(
    exchangeFrame(
      api,
      frame,
      new AbortController().signal,
      () => {
        generation += 2;
      },
      () => generation === 1,
    ),
    { name: 'AbortError' },
  );
  assert.equal(sent, 1);
});

test('a lost microphone stays muted until requested and a delayed reopen cannot undo mute', async () => {
  const original = new Map<string, PropertyDescriptor | undefined>();

  function install(key: string, value: unknown) {
    original.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }

  type Track = {
    onended: (() => void) | null;
    onmute: (() => void) | null;
    onunmute: (() => void) | null;
    muted: boolean;
    stopped: boolean;
  };
  const tracks: Track[] = [];
  const pauses: boolean[] = [];
  let processor: { onprocessorerror: (() => void) | null } | undefined;
  let attachFails = false;
  let losses = 0;
  const getUserMedia = async () => {
    const track = {
      onended: null,
      onmute: null,
      onunmute: null,
      muted: false,
      stopped: false,
      stop() {
        this.stopped = true;
      },
    };
    tracks.push(track);
    return { getTracks: () => [track] };
  };

  try {
    install('navigator', { mediaDevices: { getUserMedia } });
    install('window', { clearTimeout });
    install(
      'AudioContext',
      class {
        state = 'running';
        createMediaStreamSource() {
          return { connect() {}, disconnect() {} };
        }
        async close() {}
      },
    );
    install(
      'AudioWorkletNode',
      class {
        onprocessorerror = null;
        port = { postMessage() {}, close() {} };

        constructor() {
          if (attachFails) throw new Error('Worklet unavailable');
          processor = this;
        }

        disconnect() {}
      },
    );

    const session = new VoiceSession({} as CodeSpeechClient, {
      microphoneLost: () => losses++,
      microphonePaused: (value) => pauses.push(value),
      connected() {},
      finishing() {},
      task() {},
      line() {},
      failed: (message) => assert.fail(message),
    });

    await session.unmute();
    const paused = tracks[0].onmute!;
    tracks[0].muted = true;
    paused();
    tracks[0].muted = false;
    tracks[0].onunmute!();
    assert.deepEqual(pauses, [false, true, false]);
    assert.equal(losses, 0);

    const disconnected = tracks[0].onended!;
    disconnected();
    assert.equal(losses, 1);
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].stopped, true);
    assert.equal(tracks[0].onended, null);
    assert.equal(tracks[0].onmute, null);
    assert.equal(tracks[0].onunmute, null);

    const reopening = session.unmute();
    session.mute();
    await reopening;
    assert.equal(tracks[1].stopped, true);

    await session.unmute();
    disconnected();
    paused();
    assert.deepEqual(pauses, [false, true, false, false]);
    assert.equal(losses, 1);
    assert.equal(tracks[2].stopped, false);

    const failed = processor!.onprocessorerror!;
    failed();
    assert.equal(losses, 2);
    assert.equal(tracks[2].stopped, true);
    assert.equal(processor!.onprocessorerror, null);

    attachFails = true;
    await assert.rejects(session.unmute(), /Worklet unavailable/);
    assert.equal(tracks[3].stopped, true);
    attachFails = false;
    await session.unmute();
    failed();
    assert.equal(tracks[4].stopped, false);
    session.close();
    assert.equal(tracks[4].stopped, true);
  } finally {
    for (const [key, property] of original) {
      if (property) Object.defineProperty(globalThis, key, property);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('receipts cannot take another call’s clip and provider speech cannot impersonate status', () => {
  const at = '2026-01-01T01:00:00Z';
  const receipt = {
    id: 'one',
    speaker: 'assistant',
    text: 'Code · Started',
    at,
    callId: 'a',
    kind: 'status',
  };
  const reply = { ...receipt, kind: 'speech', callId: 'b', text: 'Started', id: 'two', clip: true };
  const ordinary = { ...receipt, kind: 'speech', id: 'three' };
  const groups = transcriptGroups([receipt, reply], [ordinary]);

  assert.deepEqual(groups, [[receipt, ordinary], [reply]]);
  assert.equal(isTaskStatus(ordinary), false);
  assert.equal(transcriptText(ordinary), 'Code · Started');
  assert.equal(transcriptText(receipt), 'Started');
});

test('replayed history merges an identical spoken update without losing its clip or a separate decision', () => {
  const at = '2026-12-26T08:00:00Z';
  const saved = { id: '1', speaker: 'assistant', at, text: 'Code · Approved this one request.' };
  const clip = { id: '2', speaker: 'assistant', at, clip: true, text: 'Approved this one request.' };
  const other = { ...clip, id: '3', text: 'Rejected this request.' };
  const user = { ...saved, speaker: 'user', id: '4' };
  const [result] = transcriptGroups([saved, clip], [saved, clip, other, user]);

  assert.deepEqual(result, [{ ...saved, id: '2', clip: true }, other, user]);
  assert.equal(transcriptGroups([saved], [{ ...clip, at: '2026-12-26T08:05:00Z' }])[0].length, 2);
});

test('matches a quoted voice receipt once without hiding corrections or different text', () => {
  const at = '2026-12-26T08:00:00Z';
  const status = { id: 'status', speaker: 'assistant', at, kind: 'status', text: 'Code · Draft saved.' };
  const clip = { id: 'spoken', speaker: 'assistant', at, kind: 'speech', clip: true };
  for (const text of ['"Draft saved."', '“Draft saved.”']) {
    const spoken = { ...clip, text };
    const again = { ...spoken, id: 'next' };
    assert.deepEqual(transcriptGroups([status], [spoken, again]), [
      [{ ...status, id: clip.id, clip: true }, again],
    ]);
    const quoted = { ...status, id: 'quoted', text: 'Code · ' + text };
    assert.deepEqual(transcriptGroups([status, quoted], [spoken]), [
      [status, { ...quoted, id: clip.id, clip: true }],
    ]);
  }
  for (const text of ['“Draft saved."', '“Draft saved.” Please check.', '"Draft skipped."']) {
    const spoken = { ...clip, text };
    assert.deepEqual(transcriptGroups([status], [spoken]), [[status, spoken]]);
  }
});

const voices = [
  { id: 'sky', label: 'Sky' },
  { id: 'sea', label: 'Sea' },
];
const models = [
  { provider: 'first', model: 'a', label: 'A', voices, defaultVoice: 'sea' },
  { provider: 'second', model: 'b', label: 'B', voices: [voices[0]], defaultVoice: 'sky' },
];

test('speech selections keep the chosen provider without retaining an incompatible voice', () => {
  assert.deepEqual(choose(models), { provider: 'first', model: 'a', voice: 'sea' });
  assert.deepEqual(choose(models, { provider: 'second', model: 'removed', voice: 'sea' }), {
    provider: 'second',
    model: 'b',
    voice: 'sky',
  });
  assert.equal(choose([]), undefined);
  assert.equal(choose(models, { provider: 'unavailable', model: 'a', voice: 'sky' }), undefined);
});

test('changing coding preferences keeps a disabled voice provider unavailable after reload', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key) => store.get(key), setItem: (key, data) => store.set(key, data) },
  });
  try {
    const calls = choose([models[1]]);
    savePreferences('device', { calls });
    const limited = { calls: [models[0]], tts: models };
    const current = preferences('device', limited);
    assert.equal(current.calls, undefined);
    savePreferences('device', { ...current, codingModel: 'new' });
    assert.equal(preferences('device', limited).calls, undefined);
    assert.deepEqual(preferences('device', { ...limited, calls: models }).calls, calls);

    store.set('device', JSON.stringify({ calls: { ...calls, extra: 'ignore' }, tts: [], codingModel: 42 }));
    savePreferences('device', {});
    assert.deepEqual(JSON.parse(store.get('device')), { calls });
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});

test('places late speech before its answer and associates a spoken status despite reflow', () => {
  const at = '2026-01-01T01:00:01Z';
  const receipt = {
    id: 'one',
    speaker: 'assistant',
    text: 'Code · Result:\nPassed',
    at,
    callId: 'a',
    kind: 'status',
  };
  const reply = { ...receipt, kind: 'speech', text: 'Result: Passed', id: 'two', clip: true };
  const user = {
    ...receipt,
    kind: 'speech',
    text: 'Code status',
    speaker: 'user',
    id: 'three',
    at: '2026-01-01T01:00:00Z',
  };
  const [group] = transcriptGroups([receipt, reply], [user]);
  assert.deepEqual(group, [user, { ...receipt, clip: true, id: 'two' }]);
});

test('matches a delayed recording across statuses but never across a new speaker turn', () => {
  const first = {
    id: 's',
    callId: 'call',
    at: '2026-01-01T01:00:00Z',
    kind: 'status',
    speaker: 'assistant',
    text: 'Code · Started',
  };
  const next = { ...first, id: 't', text: 'Code · In progress' };
  const clip = {
    ...first,
    kind: 'speech',
    text: 'Started',
    id: 'audio',
    clip: true,
    at: '2026-01-01T01:00:04Z',
  };
  const user = { ...first, speaker: 'user', kind: 'speech', id: 'u', at: '2026-01-01T01:00:02Z' };
  assert.deepEqual(transcriptGroups([first, next], [clip]), [[{ ...first, id: 'audio', clip: true }, next]]);
  assert.deepEqual(transcriptGroups([first, next, clip], [user]), [[first, next, user, clip]]);
  const different = { ...user, speaker: 'assistant', text: 'Another reply', clip: true };
  assert.deepEqual(transcriptGroups([first, different], [clip]), [[first, different, clip]]);
});

test('decode signed little endian PCM samples without changing the data', () => {
  const raw = new Int16Array([-32768, -1, 0, 1, 32767]);
  assert.deepEqual(new Int16Array(bytes(Buffer.from(raw.buffer).toString('base64')).buffer), raw);
});

test('voice delegation scopes creation and follow-ups to different targets', async () => {
  const sent = [];
  const api = new CodeSpeechClient(async (path, body) => {
    sent.push({ path, body });
    return { id: 'test' };
  });
  const profile = choose(models);
  const newTask = { targetId: 'one', model: 'coding', permissions: { debug: true, autoApprove: false } };
  await api.start({ newTask }, profile);
  await api.start({ sessionId: 'prior' }, profile);
  assert.deepEqual(sent, [
    { path: '/code/voice/start', body: { ...profile, newTask, delegate: true } },
    { path: '/code/voice/start', body: { ...profile, sessionId: 'prior', delegate: true } },
  ]);
});

test('replay requests the exact recorded answer, read aloud selects the saved turn and segment', async () => {
  const controller = new AbortController();
  const sent = [];
  const api = new CodeSpeechClient(async (path, body, { signal }) => {
    assert.equal(signal, controller.signal);
    sent.push({ path, body });
    return {};
  });
  const profile = choose(models);
  await api.replay('s', 'clip', controller.signal);
  await api.synthesize('s', 8, 2, profile, controller.signal);
  assert.deepEqual(sent, [
    { path: '/code/voice/replay', body: { sessionId: 's', id: 'clip' } },
    { path: '/code/speech/read', body: { sessionId: 's', turn: 8, part: 2, ...profile } },
  ]);
});

test('history and redial wait for the last recording to be saved on hangup', async () => {
  const release = Promise.withResolvers<void>();
  const paths: string[] = [];
  const client = new CodeSpeechClient(async (path) => {
    paths.push(path.split('?')[0]);
    if (path.endsWith('/stop')) await release.promise;
    return { messages: [], id: 'next' };
  });
  const signal = new AbortController().signal;
  const stop = client.stop('last');
  const history = client.history('task', signal);
  const dial = client.start({ sessionId: 'task' }, choose(models));

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(paths, ['/code/voice/stop']);
  release.resolve();
  await Promise.all([stop, history, dial]);
  assert.deepEqual(paths, ['/code/voice/stop', '/code/voice/history', '/code/voice/start']);
});

test('ending during setup closes the late call before redial without sending stale instructions', async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const controller = new AbortController();
  const actions: string[] = [];
  const client = new CodeSpeechClient(async (path, body) => {
    if (path.endsWith('/stop')) {
      actions.push('close ' + body.id);
      return { closed: true };
    }
    actions.push('dial ' + body.sessionId);
    started.resolve();
    await release.promise;
    return { id: body.sessionId };
  });
  const first = client.start({ sessionId: 'first' }, choose(models), controller.signal);
  await started.promise;
  controller.abort();
  const stale = client.start({ sessionId: 'cancelled' }, choose(models), controller.signal);
  const next = client.start({ sessionId: 'second' }, choose(models));
  release.resolve();

  await Promise.all([first, stale].map((p) => assert.rejects(p, { name: 'AbortError' })));
  assert.equal((await next).id, 'second');
  assert.deepEqual(actions, ['dial first', 'close first', 'dial second']);
});

test('a failed hangup releases the queue and cancelled history never requests another page', async () => {
  const calls: string[] = [];
  const client = new CodeSpeechClient(async (path) => {
    calls.push(path);
    if (path.endsWith('/stop')) throw new Error('Already closed');
    return { messages: [] };
  });
  const controller = new AbortController();
  const stop = client.stop('old');
  const history = client.history('task', controller.signal);
  controller.abort();

  await assert.rejects(stop, /Already closed/);
  await assert.rejects(history, { name: 'AbortError' });
  await client.history('task', new AbortController().signal);
  assert.deepEqual(calls, ['/code/voice/stop', '/code/voice/history?sessionId=task&limit=80']);
});
