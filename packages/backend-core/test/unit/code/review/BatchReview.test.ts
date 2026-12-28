import { organize, type Organization } from '../../../../src/modules/code/domain/Organization.js';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Batch Review', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let row: typeof session.row;

  beforeEach(() => {
    session = managedSession();
    ({ row } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('binds a separate check batch to authorized reviews and rejects partial replacement', () => {
    const state: Organization = { version: 0, items: [], projects: [] };
    row.state = 'review';
    row.review = { base: 'base', revision: 'r', files: [], checks: [], diff: '', truncated: false };
    const read = (id: string) => ({ ...row, id });
    const reviews = ['a', 'b', 'c'].map((sessionId) => ({ sessionId, revision: 'r', version: row.version }));
    const save = { action: 'saveCheckBatch', reviews, version: 0 };
    organize(state, save, read);
    const original = state.checkBatch!;
    assert.equal(new Set(original.map((item) => item.requestId)).size, 3);
    for (const invalid of [
      [reviews[0]],
      [...reviews, reviews[0]],
      [...reviews, { sessionId: 'd', revision: 'other', version: row.version }],
      Array(9).fill(reviews[0]),
    ]) {
      assert.throws(() => organize(state, { ...save, version: 1, reviews: invalid }, read));
    }
    assert.throws(() =>
      organize(state, { ...save, version: 1 }, (id) => (id === 'c' ? undefined : read(id))),
    );
    assert.equal(state.version, 1);
    assert.equal(state.checkBatch, original);
    organize(state, { action: 'forgetCheckBatch', version: 1 }, read);
    assert.equal(state.checkBatch, undefined);
  });

  it('saves two authorized reviews with independent receipts and rejects stale updates', () => {
    const state: Organization = { version: 0, projects: [], items: [] };
    const pair = { action: 'linkChecks', sessionIds: ['one', 'two'], version: 0 };
    row.state = 'review';
    row.review = { base: 'base', revision: 'saved', files: [], checks: [], diff: '', truncated: false };
    assert.throws(() => organize(state, { ...pair, sessionIds: ['one', 'one'] }, () => row));
    assert.throws(() => organize(state, pair, (id) => (id === 'one' ? row : undefined)));
    assert.equal(state.version, 0);
    organize(state, pair, (id) => ({ ...row, id }));
    const saved = state.linkedChecks!;
    assert.deepEqual(
      saved.map((e) => e.sessionId),
      pair.sessionIds,
    );
    assert.notEqual(saved[0].requestId, saved[1].requestId);
    assert.throws(() => organize(state, pair, () => row));
    organize(state, { action: 'unlinkChecks', version: state.version }, () => row);
    assert.equal(state.linkedChecks, undefined);
  });
});
