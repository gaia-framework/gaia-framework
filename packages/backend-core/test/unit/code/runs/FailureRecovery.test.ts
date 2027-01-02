import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import request from 'supertest';
import { failureOf, recoverySummary } from '../../../../src/modules/code/domain/Recovery.js';
import { CheckNotStarted, type Task, type Review } from '../../../../src/modules/code/domain/Session.js';
import { deviceHost } from '../fixtures/DeviceHost.js';
import { managedSession } from '../fixtures/ManagedSession.js';

const revision = 'd'.repeat(40);
const snapshot: Review = {
  revision, base: 'b'.repeat(40), diff: '+updated', files: [{ path: 'notes.md', status: 'M' }],
  checks: [], truncated: false,
};
function seed(row: Task) {
  row.base = snapshot.base;
  row.attempt = 'original';
  row.state = 'failed';
  row.review = structuredClone(snapshot);
  row.checkConfigured = true;
  row.verification = { revision, outcome: 'incomplete' };
}

describe('Code failure occurrences', () => {
  it('keeps an acknowledgment across rename, archive, restore and device refresh, but not another failure', async () => {
    const lab = await deviceHost();
    try {
      const { row, host, app } = lab;
      seed(row);
      host.journal.save(row);
      const taskVersion = row.version;
      const root = '/api/v1/code';
      const post = (body: object) => request(app).post(root + '/projects').auth('fixture-assistant', { type: 'bearer' }).send(body);
      const pair = await request(app).post(root + '/pairings').auth('fixture-assistant', { type: 'bearer' }).send({}).expect(200);
      const token = (await request(app).post(root + '/exchange').send({ code: pair.body.code }).expect(200)).body.token;
      const get = (path: string) => request(app).get(root + path).auth(token, { type: 'bearer' }).expect(200);
      const detail = (await get('/sessions/' + row.id)).body;
      const failureId = detail.failure.id;
      assert.equal(detail.failure.retryCheck, true);
      assert.equal((await get('/sessions')).body.sessions[0].failure.id, failureId);
      const ack = { action: 'acknowledgeFailure', version: 0, sessionId: row.id, failureId, acknowledged: true };
      await post(ack).expect(200);
      await post(ack).expect(200);
      const fromCode = (await get('/projects')).body;
      assert.equal(fromCode.version, 1);
      assert.equal(fromCode.items[0].acknowledgedFailureId, failureId);
      assert.equal((await get('/sessions/' + row.id)).body.version, taskVersion);
      await post({ ...ack, acknowledged: false }).expect(409);
      const archive = { action: 'archive', archived: true, version: 1, sessionId: row.id, sessionVersion: row.version };
      await post(archive).expect(200);
      host.updateConversation(row.owner, row.id, 'rename', { previousTitle: row.title, title: 'Renamed' });
      const renamed = (await get('/sessions')).body.sessions[0];
      assert.equal(renamed.failure.id, failureId);
      const org = (await get('/projects')).body;
      assert.equal(org.items[0].archivedVersion, renamed.version);
      await post({ ...archive, sessionVersion: renamed.version, version: org.version, archived: false }).expect(200);
      assert.equal((await get('/projects')).body.items[0].acknowledgedFailureId, failureId);
      const version = org.version + 1;
      await post({ ...ack, version, acknowledged: false }).expect(200);
      assert.deepEqual((await get('/projects')).body.items, []);
      await post({ ...ack, version: version + 1 }).expect(200);
      const next = host.read(row.owner, row.id);
      next.attempt = 'next';
      host.journal.save(next);
      assert.notEqual((await get('/sessions')).body.sessions[0].failure.id, failureId);
      await post({ ...ack, version: version + 2 }).expect(409);
      lab.identity.owner = 'someone-else';
      await post(ack).expect(403);
    } finally { lab.close(); }
  });

  it('never suppresses a live question, treats failed verdicts separately, and ignores ended prompts', () => {
    const session = managedSession();
    try {
      const row = session.row;
      seed(row);
      row.state = 'review';
      row.review!.checks = [{ name: 'calendar', status: 'failed', output: 'check' }];
      assert.equal(failureOf(row)?.outcome, 'failed');
      assert.equal(failureOf(row)?.retryCheck, false);
      row.question = { id: 'date', text: 'Which day?', options: [] };
      assert.equal(recoverySummary(row).attentionReason, 'question');
      row.state = 'stopped';
      assert.equal(recoverySummary(row).attentionReason, 'none');
      row.state = 'blocked';
      assert.equal(recoverySummary(row).attentionReason, 'blocked');
      assert.equal(failureOf(row), undefined);
    } finally { rmSync(session.dir, { recursive: true, force: true }); }
  });
});

describe('Check-only retry', () => {
  function fixture() {
    const session = managedSession();
    const { row } = session;
    const host = session.conversationHost();
    seed(row);
    row.history[0].summary = 'Verification did not start.';
    host.journal.save(row);
    const repo = host.repository(row);
    let count = 0;
    repo.tree = () => Promise.resolve(revision);
    repo.review = (checks = []) => Promise.resolve({ ...snapshot, checks });
    repo.check = () => {
      count++;
      return Promise.resolve({ name: 'test', status: 'passed', output: 'ok' });
    };
    host.repository = () => repo;
    const read = () => host.read(row.owner, row.id);
    const body = { version: row.version, action: 'rerun', failureId: failureOf(row)!.id, requestId: 'retry', revision };
    const retry = (input: object = {}) => host.mutate(row.owner, row.id, 'actions', { ...body, ...input }, true);
    async function done() {
      for (let i = 0; i < 200 && read().state === 'running'; i++) await delay(5);
      return read();
    }
    const close = () => { host.journal.close(); rmSync(session.dir, { recursive: true, force: true }); };
    return { row, repo, host, read, retry, done, close, count: () => count };
  }

  it('atomically admits a single check with no new prompt and preserves the failed turn', async () => {
    const lab = fixture();
    try {
      const results = await Promise.allSettled([lab.retry(), lab.retry(), lab.retry({ requestId: 'other' })]);
      assert.equal(results[0].status, 'fulfilled');
      assert.equal(results[2].status, 'rejected');
      const task = await lab.done();
      await lab.retry();
      assert.equal(lab.count(), 1);
      assert.equal(task.state, 'review');
      assert.equal(task.review?.checks[0].status, 'passed');
      assert.equal(task.review?.revision, revision);
      assert.equal(task.history.length, 1);
      assert.equal(task.history[0].summary, 'Verification did not start.');
      assert.equal(task.checkAttempts?.length, 1);
      assert.equal(task.checkAttempts?.[0].outcome, 'passed');
      assert.equal(task.checkAttempts?.[0].actor, 'owner');
      assert.notEqual(task.attempt, lab.row.attempt);
      assert.equal(failureOf(task), undefined);
    } finally { lab.close(); }
  });

  it('refuses stale checkouts, stale IDs, unrelated actions, and attempts with uncertain dispatch', async () => {
    const lab = fixture();
    try {
      await assert.rejects(lab.retry({ failureId: 'old' }), { status: 409 });
      await assert.rejects(lab.retry({ action: 'commit' }), { status: 409 });
      lab.repo.tree = () => Promise.resolve('other');
      lab.repo.review = () => Promise.resolve({ ...snapshot, revision: 'other', diff: '+other' });
      await assert.rejects(lab.retry(), { status: 409 });
      assert.equal(lab.read().review?.diff, '+other');
      assert.equal(failureOf(lab.read())?.id, failureOf(lab.row)?.id);
      assert.equal(failureOf(lab.read())?.retryCheck, false);
      assert.equal(lab.count(), 0);
      for (const variant of [{ accessMode: 'read' }, { checkConfigured: false }, { base: undefined },
        { verification: undefined }, { verification: { revision, outcome: 'unknown' } }]) {
        const row = Object.assign(structuredClone(lab.row), variant);
        assert.equal(failureOf(row)?.retryCheck, false);
      }
    } finally { lab.close(); }
  });

  for (const [mode, reason] of [['refused', 'incomplete'], ['lost', 'unknown'], ['changed', 'unknown']]) {
    it('records the actual outcome when verification was ' + mode, async () => {
      const lab = fixture();
      try {
        if (mode === 'changed') lab.repo.review = () => Promise.resolve({ ...snapshot, revision: 'changed' });
        else lab.repo.check = () => Promise.reject(mode === 'refused' ? new CheckNotStarted() : new Error('offline'));
        await lab.retry();
        const failed = await lab.done();
        assert.equal(failed.state, 'failed');
        assert.equal(failed.review?.checks.length, 0);
        assert.equal(failureOf(failed)?.outcome, reason);
        assert.equal(failureOf(failed)?.retryCheck, mode === 'refused');
        assert.notEqual(failureOf(failed)?.id, failureOf(lab.row)?.id);
      } finally { lab.close(); }
    });
  }
});
