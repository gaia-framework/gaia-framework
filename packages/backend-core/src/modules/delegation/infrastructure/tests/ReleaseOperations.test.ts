import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { operation } from '../../domain/ReleaseOperation.js';
import { decision } from './recovery/Worker.test.fixture.js';
import { releaseFixture, actions, repo, head, base } from './recovery/Release.test.fixture.js';

describe('Exact release authority and independent provider readback', function () {
  this.timeout(30000);
  let f: Awaited<ReturnType<typeof releaseFixture>>;
  beforeEach(async () => {
    f = await releaseFixture();
  });
  afterEach(async () => {
    await f.close();
  });
  const propose = (steps: string[], permission: 'prepare' | 'release' | 'review' = 'release') =>
    f.app.propose(f.owner, { objective: 'Release rehearsal', permission, steps });
  const change = (plan: { id: string; revision: number }, command: string) =>
    f.app.change(f.owner, plan.id, decision(plan.revision, command));
  const run = async (steps: string[]) => change(await propose(steps), 'authorize');
  const read = (id: string) => f.app.get(f.owner, id);

  it('extends a live lease and rejects expired, replaced and stale heartbeats', async () => {
    const plan = await propose([actions.branch]);
    const first = randomUUID();
    const second = randomUUID();
    const now = Date.parse(plan.updatedAt) + 86400000;
    assert.ok(await f.store.lock(f.owner, plan.id, plan.revision, first, now));
    assert.ok(await f.store.renew(f.owner, plan.id, plan.revision, first, now + 60000));
    assert.equal(await f.store.lock(f.owner, plan.id, plan.revision, second, now + 120000), false);
    assert.equal(await f.store.renew(f.owner, plan.id, plan.revision, first, now + 180000), false);
    assert.ok(await f.store.lock(f.owner, plan.id, plan.revision, second, now + 180000));
    assert.equal(await f.store.renew(f.owner, plan.id, plan.revision, first, now + 190000), false);
  });
  it('withdraws a grant on policy change or a changed target during a wait', async () => {
    f.state.green = false;
    const plan = await run([actions.merge]);
    await f.app.policy(f.owner, { revision: 0, frozen: true });
    await f.app.policy(f.owner, { revision: 1, frozen: false });
    f.state.green = true;
    await f.advance();
    const review = await read(plan.id);
    assert.equal(review.status, 'review');
    assert.equal(f.state.writes.length, 0);
  });
  it('honors a freeze during the last provider check before publication', async () => {
    const draft = await propose([actions.publish]);
    let frozen = false;
    globalThis.fetch = async (input, init) => {
      const response = await f.state.fetch(input, init);
      if (!frozen && String(input).endsWith('/git/ref/tags/v1.2.3')) {
        const row = await f.store.load(f.owner, draft.id);
        if (row?.status === 'running' && row.steps[0].authorizedAt) {
          await f.app.policy(f.owner, { revision: 0, frozen: true });
          frozen = true;
        }
      }
      return response;
    };
    await change(draft, 'authorize');
    assert.ok(frozen);
    assert.deepEqual(f.state.writes, []);
  });
  it('requires explicit authorization and serializes a sequence across host restarts', async () => {
    const draft = await propose([
      actions.branch,
      actions.merge,
      actions.rerun,
      actions.dispatch,
      actions.publish,
    ]);
    assert.deepEqual(draft.actions, ['authorize', 'stop']);
    assert.match(draft.steps[4].detail, /0 assets.*first release may still appear as Latest/);
    await assert.rejects(change(draft, 'start'));
    assert.equal(f.state.writes.length, 0);
    const results = await Promise.allSettled([change(draft, 'authorize'), change(draft, 'authorize')]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.deepEqual(f.state.writes, ['/git/refs']);
    for (let n = 0; n < 5; n++) await f.advance();
    const current = await read(draft.id);
    assert.equal(current.status, 'completed', JSON.stringify(current));
    assert.ok(current.result);
    assert.deepEqual(f.state.writes, [
      '/git/refs',
      '/pulls/42/merge',
      '/actions/runs/26/rerun-failed-jobs',
      '/actions/workflows/34/dispatches',
      '/releases/70',
    ]);
    assert.equal((await f.app.settings(f.owner)).dailyChangesUsed, 5);
    const follow = await change(current, 'audit');
    f.state.notes = 'Changed';
    await f.advance();
    const result = await read(follow.id);
    assert.match(result.events[0].message, /1 changed/);
    assert.equal(result.result, current.result);
    assert.equal(f.state.writes.length, 5);
  });
  it('only materializes the original private diff on a new branch and verifies changed blobs', async () => {
    const plan = await change(await propose([actions.patch], 'prepare'), 'start');
    assert.equal(plan.status, 'completed', JSON.stringify(plan));
    assert.equal(f.state.writes.length, 0);
    const label = 'apply-patch ' + repo + ' ' + plan.id + ' 1 gaia/sdk';
    const review = await change(await propose([label], 'review'), 'start');
    assert.equal(review.steps[0].patch, plan.steps[0].patch);
    assert.equal(review.status, 'review');
    await change(review, 'approve');
    await f.advance();
    const receipt = await read(review.id);
    assert.equal(receipt.status, 'completed', JSON.stringify(receipt));
    assert.deepEqual(f.state.writes, ['/git/trees', '/git/commits', '/git/refs']);
    await assert.rejects(propose([label]));
    const next = await change(receipt, 'audit');
    f.state.changes[0].content = 'different';
    await f.advance();
    assert.match((await read(next.id)).events[0].message, /1 unavailable/);
  });
  it('links a new branch to one draft PR without guessing the future commit', async () => {
    const prepared = await change(await propose([actions.patch], 'prepare'), 'start');
    const plan = await run([
      'apply-patch ' + repo + ' ' + prepared.id + ' 1 gaia/sdk',
      'draft-pr ' + repo + ' gaia/sdk develop',
    ]);
    await f.advance();
    await f.advance();
    const result = await read(plan.id);
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.deepEqual(f.state.writes, ['/git/trees', '/git/commits', '/git/refs', '/pulls']);
    assert.equal(f.state.drafts.length, 1);
  });
  it('stops the chain on a failed run and does not publish', async () => {
    f.state.run = 'failure';
    const plan = await run([actions.dispatch, actions.publish]);
    await f.advance();
    assert.equal((await read(plan.id)).status, 'failed');
    assert.equal(f.state.published, false);
  });
  it('waits on a skipped required check and rechecks before merge', async () => {
    f.state.green = false;
    const plan = await run([actions.merge]);
    assert.equal(plan.status, 'monitoring');
    assert.equal(f.state.writes.length, 0);
    f.state.green = true;
    await f.advance();
    await f.advance();
    assert.equal((await read(plan.id)).status, 'completed');
    assert.equal(f.state.writes.length, 1);
  });
  it('consumes an open-PR readiness check only after verifying its matching merge', async () => {
    const plan = await run(['ready ' + repo + '#42 ' + head + ' ' + base, actions.merge]);
    await f.advance();
    const result = await read(plan.id);
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.steps[0].status, 'verified');
    assert.equal(f.state.writes.length, 1);
    await change(result, 'audit');
    await f.advance();
    assert.match((await read(plan.id)).events[0].message, /1 of 1 still match/);
  });
  it('revokes automatic authority on pause and requires individual approval on resume', async () => {
    f.state.green = false;
    const plan = await run([actions.merge]);
    const paused = await change(plan, 'pause');
    f.state.green = true;
    const review = await change(paused, 'resume');
    assert.equal(review.status, 'review');
    assert.equal(f.state.writes.length, 0);
    await change(review, 'approve');
    await f.advance();
    assert.equal((await read(plan.id)).status, 'completed');
  });
  it('refuses unsupported grants and branch replacement', async () => {
    for (const step of [
      'manual step',
      'workflow invalid',
      'remind 2030-05-01T14:00:00Z Reminder',
      'branch ' + repo + ' ' + head + ' main',
      'branch ' + repo + ' ' + head + ' release/../bad',
      actions.merge + ' bypass',
      'rerun ' + repo + ' 0 1 ' + head,
      actions.dispatch.replace('v1.2.3', '../bad'),
    ])
      await assert.rejects(propose([step]));
    assert.equal(operation('publish ' + repo + ' 55 v1.2.3 bad'), undefined);
    await assert.rejects(propose([actions.dispatch, actions.dispatch.replace(repo, repo.toUpperCase())]));
    f.caps.releaseActions = [];
    await assert.rejects(propose([actions.publish]));
    assert.equal(f.state.writes.length, 0);
  });
  it('halts on a changed release body, moved tag, changed PR head or expired target', async () => {
    const review = await change(await propose([actions.publish], 'review'), 'start');
    f.state.notes = 'Changed';
    await assert.rejects(change(review, 'approve'));
    f.state.tag = base;
    await assert.rejects(propose([actions.publish]));
    const merge = await change(await propose([actions.merge], 'review'), 'start');
    f.state.head = base;
    await assert.rejects(change(merge, 'approve'));
    await f.advance(8 * 86400000);
    assert.equal((await read(merge.id)).status, 'expired');
    assert.equal(f.state.writes.length, 0);
  });
  it('limits an entire release, preserving the earlier verified receipt after a worker restart', async () => {
    for (const changeLimit of [0, 1]) {
      const plan = await f.app.propose(f.owner, {
        objective: 'Limited release',
        permission: 'release',
        steps: [actions.branch, actions.merge],
        changeLimit,
      });
      await change(plan, 'authorize');
      await f.advance();
      const result = await read(plan.id);
      assert.equal(result.status, 'paused');
      assert.equal(result.changesUsed, changeLimit);
      assert.equal(result.steps[0].status, changeLimit ? 'verified' : 'pending');
      assert.deepEqual(result.actions, ['stop']);
      assert.equal((await f.store.load(f.owner, plan.id))?.releaseGrant, undefined);
    }
    assert.deepEqual(f.state.writes, ['/git/refs']);
  });

  it('blocks the same dispatch from another plan even if the first lost its response', async () => {
    f.state.lost = '/actions/workflows/34/dispatches';
    const first = await propose([actions.dispatch]);
    const other = await propose([actions.dispatch]);
    const original = await change(first, 'authorize');
    assert.equal(original.status, 'uncertain');
    const denied = await f.service().change(f.owner, other.id, decision(other.revision, 'authorize'));
    assert.equal(denied.status, 'paused');
    assert.equal(denied.changesUsed, 0);
    assert.equal((await f.app.settings(f.owner)).metrics?.duplicateChangesBlocked, 1);
    await f.advance();
    assert.deepEqual(f.state.writes, ['/actions/workflows/34/dispatches']);
  });

  it('honors the account cap and never retries after an uncertain dispatch', async () => {
    await f.app.policy(f.owner, { revision: 0, frozen: false, ownerDailyLimit: 1 });
    const plan = await run([actions.branch, actions.merge]);
    assert.equal(plan.status, 'running');
    await f.advance();
    assert.equal((await read(plan.id)).status, 'paused');
    assert.deepEqual(f.state.writes, ['/git/refs']);
  });
  for (const [action, path] of [
    [actions.branch, '/git/refs'],
    [actions.publish, '/releases/70'],
  ]) {
    it('requires a positive provider receipt for ' + path, async () => {
      f.state.lost = path;
      const plan = await run([action, actions.merge]);
      assert.equal(plan.status, 'uncertain');
      await f.advance();
      assert.equal((await read(plan.id)).status, 'uncertain');
      assert.deepEqual(f.state.writes, [path]);
    });
  }
  it('keeps uncorrelated dispatch uncertain and blocks dependents', async () => {
    f.state.lost = '/actions/workflows/34/dispatches';
    const plan = await run([actions.dispatch, actions.publish]);
    for (let i = 0; i < 3; i++) await f.advance();
    assert.equal((await read(plan.id)).status, 'uncertain');
    assert.equal(f.state.writes.length, 1);
  });
  it('recovers a lost merge response and checks original parents without replaying', async () => {
    f.state.lost = '/pulls/42/merge';
    const plan = await run([actions.merge]);
    assert.equal(plan.status, 'uncertain');
    await f.advance();
    assert.equal((await read(plan.id)).status, 'completed');
    assert.equal(f.state.writes.length, 1);
  });
});
