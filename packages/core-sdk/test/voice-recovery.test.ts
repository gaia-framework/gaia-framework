import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { VoiceConnectionRecovery } from '../src/voice/VoiceConnectionRecovery';
import type { VoiceRecoveryHost } from '../src/voice/VoiceConnectionRecovery';

async function advance(t: TestContext, ms: number) {
  t.mock.timers.tick(ms);

  await new Promise(resolve => setImmediate(resolve));
}

function setup(prepare: VoiceRecoveryHost['prepare'] = async () => {}) {
  const connected: Array<string | undefined> = [];
  const failures: string[] = [];
  let disconnected = 0;
  const recovery = new VoiceConnectionRecovery({
    prepare,
    connect: id => connected.push(id),
    disconnect: () => disconnected++,
    recovering() {},
    failed: message => failures.push(message)
  },
    { delaysMs: [5, 5], startupMs: 30, healthyMs: 1000 });

  return {
    recovery,
    connected,
    failures,
    disconnected: () => disconnected
  };
}

test('replacement authenticates with the GAIA identity and has a finite retry budget', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prepared: Array<string | undefined> = [];
  const s = setup(async id => {
    prepared.push(id);
  });
  s.recovery.begin();
  s.recovery.ready('gaia-session');
  s.recovery.lost();
  s.recovery.lost();

  await advance(t, 5);

  assert.deepEqual(s.connected, [undefined, 'gaia-session']);

  s.recovery.ready('gaia-session');
  s.recovery.lost();

  await advance(t, 5);

  s.recovery.ready('gaia-session');
  s.recovery.lost();

  assert.equal(s.failures.length, 1);
  assert.equal(s.connected.length, 3);
  assert.deepEqual(prepared, ['gaia-session', 'gaia-session']);

  s.recovery.stop();
});

test('End Call fences a late successful authentication callback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let done!: () => void;
  let signal!: AbortSignal;
  const s = setup(async (_id, value) => {
    signal = value;

    await new Promise<void>(resolve => {
      done = resolve;
    });
  });
  s.recovery.begin();
  s.recovery.ready('session');
  s.recovery.lost();

  await advance(t, 5);

  s.recovery.stop();
  done();

  await advance(t, 0);

  assert(signal.aborted);

  assert.equal(s.connected.length, 1);
});

test('revoked authentication stops replacement instead of retrying a provider session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup(async () => {
    throw Object.assign(new Error('Revoked'), { status: 403 });
  });
  s.recovery.begin();
  s.recovery.lost();

  await advance(t, 5);

  assert.equal(s.failures.length, 1);
  assert.equal(s.connected.length, 1);
});

test('an open socket without session.ready times out and cannot retry forever', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup();
  s.recovery.begin();

  for (let i = 0; i < 3; i++) {
    await advance(t, 30);
    await advance(t, 5);
  }

  assert.equal(s.connected.length, 3);
  assert.equal(s.failures.length, 1);
});

test('waits for closing ownership without opening rejected replacement sockets', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const s = setup(async id => {
    assert.equal(id, 'session');

    if (++reads < 4)
      return { retryAfterMs: 4 };
  });
  s.recovery.begin();
  s.recovery.ready('session');
  s.recovery.lost();

  await advance(t, 5);

  for (let i = 0; i < 3; i++) {
    assert.equal(s.connected.length, 1);

    await advance(t, 4);
  }

  assert.equal(reads, 4);
  assert.deepEqual(s.connected, [undefined, 'session']);
  assert.deepEqual(s.failures, []);

  s.recovery.stop();
});

test('End Call aborts an ownership wait and never opens a replacement', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const s = setup(async () => {
    reads++;

    return { retryAfterMs: 4 };
  });
  s.recovery.begin();
  s.recovery.ready('session');
  s.recovery.lost();

  await advance(t, 5);

  s.recovery.stop();

  await advance(t, 100);

  assert.equal(reads, 1);
  assert.equal(s.connected.length, 1);
  assert.deepEqual(s.failures, []);
});

test('a stuck owner remains subject to the recovery deadline and finite retry budget', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup(async () => ({ retryAfterMs: 4 }));
  s.recovery.begin();
  s.recovery.ready('session');
  s.recovery.lost();

  for (let i = 0; i < 2; i++) {
    await advance(t, 5);
    await advance(t, 30);
  }

  assert.equal(s.connected.length, 1);
  assert.equal(s.failures.length, 1);
});

test('revocation during ownership drain stops recovery immediately', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const s = setup(async () => {
    if (++reads === 1)
      return { retryAfterMs: 4 };

    throw Object.assign(new Error('Revoked'), { status: 401 });
  });
  s.recovery.begin();
  s.recovery.ready('session');
  s.recovery.lost();

  await advance(t, 5);
  await advance(t, 4);

  assert.equal(s.connected.length, 1);
  assert.equal(s.failures.length, 1);
});

test('repeated media reconnecting notifications cannot extend the recovery deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup();
  s.recovery.begin();
  s.recovery.ready('session');
  s.recovery.reconnecting();
  await advance(t, 20);
  s.recovery.reconnecting();
  await advance(t, 10);
  assert.equal(s.disconnected(), 1);
  await advance(t, 5);
  assert.deepEqual(s.connected, [undefined, 'session']);
  s.recovery.stop();
});

test('media can recover in place before the deadline without replacing its session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup();
  s.recovery.begin();
  s.recovery.ready('session');
  s.recovery.reconnecting();
  await advance(t, 20);
  s.recovery.ready('session');
  await advance(t, 30);
  assert.equal(s.disconnected(), 0);
  assert.equal(s.connected.length, 1);
  s.recovery.reconnecting();
  s.recovery.stop();
  await advance(t, 40);
  assert.equal(s.disconnected(), 0);
});
