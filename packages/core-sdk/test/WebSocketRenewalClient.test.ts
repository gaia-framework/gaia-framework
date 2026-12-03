import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketRenewalClient } from '../src/auth/WebSocketRenewalClient.ts';

function fixture() {
  const sent: Record<string, unknown>[] = [];
  let exchanges = 0;
  const failures: string[] = [];
  const initial = {
    connectionId: 'connection',
    revision: 0,
    expiresAt: Date.now() + 120_000,
    challenge: 'challenge'
  };
  const client = new WebSocketRenewalClient({
    exchange: async () => {
      ++exchanges;

      return { grant: 'grant', expiresAt: Date.now() + 60_000 };
    },
    send: data => sent.push(JSON.parse(data)),
    failed: reason => failures.push(reason),
    commandId: () => 'command',
  });

  return {
    client,
    initial,
    sent,
    failures,
    exchanges: () => exchanges
  };
}

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

test('does not poll or exchange for an older server without renewal negotiation', async () => {
  const f = fixture();

  try {
    assert.equal(f.client.consume('{"type":"voice.session.state"}'), false);

    f.client.credentialsRefreshed();

    await settle();

    assert.equal(f.exchanges(), 0);
  } finally {
    f.client.dispose();
  }
});

test('serializes refresh notifications and consumes only connection messages', async () => {
  const f = fixture();

  try {
    assert.equal(f.client.consume(JSON.stringify({ type: 'connection.auth.challenge', payload: f.initial })), true);

    f.client.credentialsRefreshed();
    f.client.credentialsRefreshed();

    await settle();

    assert.equal(f.exchanges(), 1);
    assert.deepEqual(f.sent[0], { type: 'connection.auth.renew', id: 'command', payload: { grant: 'grant' } });

    f.client.consume(JSON.stringify({
      type: 'connection.auth.renewed',
      id: 'command',
      payload: {
        ...f.initial,
        revision: 1,
        expiresAt: f.initial.expiresAt + 900_000,
        challenge: 'next'
      }
    }));

    assert.deepEqual(f.failures, []);
  } finally {
    f.client.dispose();
  }
});

test('does not let unrelated or old acknowledgments replace the current authority', async () => {
  const f = fixture();

  try {
    f.client.consume(JSON.stringify({ type: 'connection.auth.challenge', payload: f.initial }));
    f.client.credentialsRefreshed();

    await settle();

    f.client.consume(JSON.stringify({
      type: 'connection.auth.renewed',
      id: 'other',
      payload: {
        ...f.initial,
        revision: 1,
        expiresAt: f.initial.expiresAt + 900_000,
        challenge: 'next'
      }
    }));
    f.client.credentialsRefreshed();

    await settle();

    assert.equal(f.exchanges(), 1);
  } finally {
    f.client.dispose();
  }
});

test('disposal aborts an in-flight grant and cannot send credentials to a replacement socket', async () => {
  let finish!: (value: { grant: string; expiresAt: number }) => void;
  let signal!: AbortSignal;
  const sent: string[] = [];
  const client = new WebSocketRenewalClient({
    exchange: (_, current) => {
      signal = current;

      return new Promise(resolve => {
        finish = resolve;
      });
    },
    send: data => sent.push(data),
    failed: () => assert.fail('Disposed connection failed'),
  });
  client.consume(JSON.stringify({
    type: 'connection.auth.challenge',
    payload:
    {
      connectionId: 'connection',
      revision: 0,
      expiresAt: Date.now() + 120_000,
      challenge: 'challenge'
    }
  }));
  client.credentialsRefreshed();
  client.dispose();

  assert.equal(signal.aborted, true);

  finish({ grant: 'grant', expiresAt: Date.now() + 60_000 });

  await settle();

  assert.deepEqual(sent, []);
});

test('rejects malformed deadlines without feeding them into application routing', () => {
  const f = fixture();

  assert.equal(f.client.consume('{"type":"connection.auth.challenge","payload":{}}'), true);
  assert.deepEqual(f.failures, ['unavailable']);
});

test('lost acknowledgments retry the identical command without another grant exchange', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const f = fixture();
  t.after(() => f.client.dispose());
  f.client.consume(JSON.stringify({ type: 'connection.auth.challenge', payload: f.initial }));
  f.client.credentialsRefreshed();

  await settle();

  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(3_000);

    await settle();
  }

  assert.equal(f.exchanges(), 1);
  assert.equal(f.sent.length, 3);
  assert.deepEqual(f.sent, [f.sent[0], f.sent[0], f.sent[0]]);

  t.mock.timers.tick(3_000);

  await settle();

  assert.deepEqual(f.failures, ['unavailable']);
  assert.equal(f.exchanges(), 1);
});

test('a delayed HTTP response cannot send a grant after the authority deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const sent: string[] = [], failures: string[] = [];
  let finish!: (grant: { grant: string; expiresAt: number }) => void;
  let signal!: AbortSignal;
  const client = new WebSocketRenewalClient({
    exchange: (_, request) => {
      signal = request;

      return new Promise(resolve => {
        finish = resolve;
      });
    },
    send: data => sent.push(data),
    failed: reason => failures.push(reason),
  });
  t.after(() => client.dispose());
  client.consume(JSON.stringify({
    type: 'connection.auth.challenge',
    payload:
    {
      connectionId: 'connection',
      revision: 0,
      expiresAt: Date.now() + 1_000,
      challenge: 'challenge'
    }
  }));
  client.credentialsRefreshed();
  t.mock.timers.tick(1_000);

  await settle();

  assert.deepEqual(failures, ['expired']);
  assert.equal(signal.aborted, true);

  finish({ grant: 'late', expiresAt: Date.now() + 60_000 });

  await settle();

  assert.deepEqual(sent, []);

  client.consume(JSON.stringify({
    type: 'connection.auth.renewed',
    id: 'late',
    payload:
    {
      connectionId: 'connection',
      revision: 1,
      expiresAt: Date.now() + 100_000,
      challenge: 'next'
    }
  }));
  client.credentialsRefreshed();

  await settle();

  assert.deepEqual(sent, []);
  assert.deepEqual(failures, ['expired']);
});

test('failed HTTP exchanges use a bounded retry budget and never emit a renewal command', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  let exchanges = 0;
  const failures: string[] = [];
  const client = new WebSocketRenewalClient({
    exchange: async () => {
      ++exchanges;

      throw new Error('offline');
    },
    send: () => assert.fail('No authority was obtained'),
    failed: reason => failures.push(reason),
  });
  t.after(() => client.dispose());
  client.consume(JSON.stringify({
    type: 'connection.auth.challenge',
    payload:
    {
      connectionId: 'connection',
      revision: 0,
      expiresAt: Date.now() + 120_000,
      challenge: 'challenge'
    }
  }));
  client.credentialsRefreshed();

  await settle();

  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(2_000);

    await settle();
  }

  assert.equal(exchanges, 3);
  assert.deepEqual(failures, ['unavailable']);

  t.mock.timers.tick(120_000);

  await settle();

  assert.equal(exchanges, 3);
  assert.deepEqual(failures, ['unavailable']);
});
