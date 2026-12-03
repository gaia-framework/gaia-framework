import assert from 'node:assert/strict';
import { capacityFixtureUrl } from '../../../../integration/workspaces/machines/support/MachineCapacityClosedFixtureUrl.js';
import { observeClosedCapacityRefusal, finishClosedCapacityTransactions } from '../../../../integration/workspaces/machines/support/MachineCapacityClosedFixtureWait.js';

const database = '/gaia_machine_capacity_closed', password = 'SYNTHETIC_TEST_PASSWORD';
const base = 'postgres://fixture:' + password + '@localhost' + database;
function refuses(value: unknown): void {
  assert.throws(() => capacityFixtureUrl(value), error => error instanceof Error
    && error.message === 'Dedicated loopback machine capacity fixture URL required'
    && !error.message.includes(password) && !('input' in error) && !('cause' in error));
}

function transaction(name: string, events: string[], fail?: Error, onRollback?: () => void) {
  let completed = false;
  return {
    isCompleted: () => completed, rollback: async () => {
      events.push(name);
      onRollback?.();
      if (fail) throw fail;
      completed = true;
    }
  };
}

async function failures(work: Promise<void>): Promise<readonly unknown[]> {
  try { await work; } catch (error) {
    assert(error instanceof AggregateError);
    return error.errors;
  }
  assert.fail('Expected actual joined fixture failure');
}

describe('Closed capacity fixture URL and owned wait guards without any DB', () => {
  it('retains exact postgres/postgresql loopback/database credentials with optional ordinary port', () => {
    for (const scheme of ['postgres', 'postgresql']) for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      const value = scheme + '://fixture:' + password + '@' + host + ':5432' + database;
      assert.equal(capacityFixtureUrl(value), value);
    }
  });
  it('refuses remote/absent hosts and any other database', () => {
    for (const value of ['postgres://remote.example' + database, 'postgres://localhost/other', 'postgres:///gaia_machine_capacity_closed']) refuses(value);
  });
  it('refuses all query options including host/port override, file-reading TLS and an empty query', () => {
    for (const query of ['?host=remote.example', '?port=5433', '?options=-csearch_path=other', '?sslcert=DO_NOT_READ',
      '?sslkey=DO_NOT_READ', '?sslrootcert=DO_NOT_READ', '?db=other', '?']) refuses(base + query);
  });
  it('refuses every fragment including an empty fragment', () => {
    refuses(base + '#value');
    refuses(base + '#');
  });
  it('refuses arbitrary schemes and sanitizes malformed URL errors instead of retaining credential input', () => {
    for (const value of ['http://localhost' + database, 'socket:/tmp/pg?db=gaia_machine_capacity_closed',
    'file://localhost' + database, 'postgres://fixture:' + password + '@[bad' + database]) refuses(value);
  });
  it('refuses direct and URL-encoded socket-host alternatives', () => {
    refuses('/tmp/socket gaia_machine_capacity_closed');
    refuses('postgres://%2Ftmp' + database);
  });
  it('refuses invalid scalars, control/whitespace, invalid ports and oversized values', () => {
    for (const value of [undefined, null, 1, base + '\n', base.replace('localhost', 'local\nhost'),
      'postgres://localhost:0' + database, 'postgres://localhost:65536' + database, 'x'.repeat(4097)]) refuses(value);
  });
  it('refuses every ASCII control and space before URL normalization can discard it', () => {
    for (let code = 0; code <= 0x20; code++) {
      const character = String.fromCodePoint(code);
      refuses('postgres://fixture:prefix' + character + password + '@localhost' + database);
    }
  });
  it('refuses DEL in credentials and at either URI boundary', () => {
    const character = String.fromCodePoint(0x7f);
    refuses('postgres://fixture:prefix' + character + password + '@localhost' + database);
    refuses(character + base);
    refuses(base + character);
  });
  it('preserves allowed characters immediately outside the forbidden ASCII ranges', () => {
    for (const code of [0x21, 0x7e, 0x80]) {
      const value = 'postgres://fixture:prefix' + String.fromCodePoint(code) + password + '@localhost' + database;
      assert.equal(capacityFixtureUrl(value), value);
    }
  });
  it('preserves the existing non-ASCII whitespace and Unicode credential contract', () => {
    for (const character of ['\u0085', '\u00a0', '\u1680', '\u2003', '\ufeff', '雪', '🧪']) {
      const value = 'postgres://fixture:prefix' + character + password + '@localhost' + database;
      assert.equal(capacityFixtureUrl(value), value);
    }
  });
  it('does not add backslash to the credential predicate or weaken hostname validation', () => {
    const value = 'postgres://fixture:prefix\\suffix' + password + '@localhost' + database;
    assert.equal(capacityFixtureUrl(value), value);
    refuses('postgres://local\\host' + database);
  });
  it('joins the actual intended refusal and rolls both owned transactions back', async () => {
    const events: string[] = [], observed = observeClosedCapacityRefusal(Promise.reject(new Error('Machine capacity prerequisites are closed')));
    await finishClosedCapacityTransactions([transaction('holder', events), transaction('waiting', events)], observed, []);
    assert.deepEqual(events, ['holder', 'waiting']);
  });
  it('joins an early unrelated rejection even before the blocker observer would run', async () => {
    const events: string[] = [], observed = observeClosedCapacityRefusal(Promise.reject(new Error('Different early SQL failure')));
    const value = await observed;
    assert(!value.ok);
    const errors = await failures(finishClosedCapacityTransactions([transaction('holder', events), transaction('waiting', events)], observed, []));
    assert.equal(errors[0], value.error);
    assert.deepEqual(events, ['holder', 'waiting']);
  });
  it('preserves the original barrier error plus an unexpectedly accepted writer assertion', async () => {
    const original = new Error('Specific blocker not observed'), observed = observeClosedCapacityRefusal(Promise.resolve());
    const value = await observed;
    assert(!value.ok);
    const errors = await failures(finishClosedCapacityTransactions([], observed, [original]));
    assert.equal(errors[0], original);
    assert.equal(errors[1], value.error);
  });
  it('preserves policy failure and both rollback errors without leaving the second transaction unjoined', async () => {
    const original = new Error('Policy insertion failed'), first = new Error('First rollback failed'), second = new Error('Second rollback failed');
    const events: string[] = [], observed = observeClosedCapacityRefusal(Promise.reject(new Error('Machine capacity prerequisites are closed')));
    const errors = await failures(finishClosedCapacityTransactions([transaction('holder', events, first), transaction('waiting', events, second)], observed, [original]));
    assert.deepEqual(errors, [original, first, second]);
    assert.deepEqual(events, ['holder', 'waiting']);
  });
  it('rolls back before waiting for a still blocked operation and handles a single allocated transaction', async () => {
    const events: string[] = [];
    let unblock!: () => void;
    const work = new Promise<void>((_resolve, reject) => { unblock = () => reject(new Error('Machine capacity prerequisites are closed')); });
    await finishClosedCapacityTransactions([transaction('only-holder', events, undefined, () => unblock())], observeClosedCapacityRefusal(work), []);
    assert.deepEqual(events, ['only-holder']);
  });
});
