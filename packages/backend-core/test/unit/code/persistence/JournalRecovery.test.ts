import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CodeHost } from '../../../../src/infrastructure/code/CodeHost.js';
import { Journal, digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Journal Recovery', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let dir: typeof session.dir;
  let row: typeof session.row;

  beforeEach(() => {
    session = managedSession();
    ({ dir, row } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('closes only the interrupted check as unknown and preserves its receipt on restart', () => {
    let journal = new Journal(dir);
    row.attempt = 'retry';
    row.base = 'a'.repeat(40);
    row.history = [{ prompt: 'Edit', summary: 'Verification did not start.' }];
    const details = { actor: 'owner' as const, revision: 'tree', started: new Date().toISOString() };
    row.checkAttempts = [
      { ...details, id: 'original', outcome: 'incomplete' },
      { ...details, id: row.attempt, outcome: 'pending' },
    ];
    journal.save(row);
    journal.reserve(row.owner, 'retry-request', 'fingerprint', row.id);
    journal.close();
    journal = new Journal(dir);
    try {
      const recovered = journal.get(row.owner, row.id);
      assert.equal(recovered.state, 'blocked');
      assert.deepEqual(recovered.checkAttempts?.map(entry => entry.outcome), ['incomplete', 'unknown']);
      assert.deepEqual(recovered.history, row.history);
      assert.equal(recovered.interruptedBase, row.base);
      assert.equal(journal.prior(row.owner, 'retry-request', 'fingerprint')?.id, row.id);
    } finally {
      journal.close();
    }
  });

  it('preserves replay receipts and blocks uncertain work on restart', () => {
    let j = new Journal(dir);
    j.save(row);
    j.reserve(row.owner, 'request', 'fingerprint', row.id);
    j.close();
    j = new Journal(dir);
    try {
      assert.throws(() => j.get('bob', row.id));
      assert.deepEqual(j.list('bob'), []);
      assert.equal(j.get('alice', row.id).state, 'blocked');
      assert.equal(j.events(row.id, 1).length, 1);
      assert.equal(j.prior('alice', 'request', 'fingerprint')?.id, row.id);
      assert.throws(() => j.prior('alice', 'request', 'other'));
      assert.equal(j.prior('bob', 'request', 'fingerprint'), undefined);
    } finally {
      j.close();
    }
  });
  it('retains the exact review without stale checks if interrupted before a GitHub write', () => {
    let journal = new Journal(dir);
    row.github = true;
    row.commitSha = row.pushed = 'b'.repeat(40);
    row.commitRevision = 'tree';
    row.githubFollowUpReview = {
      revision: 'tree', base: 'base', files: [], diff: '', truncated: false,
      checks: [{ name: 'test', status: 'passed', output: '' }],
    };
    journal.save(row);
    journal.close();
    journal = new Journal(dir);
    try {
      const recovered = journal.get(row.owner, row.id);
      assert.equal(recovered.state, 'blocked');
      assert.equal(recovered.interruptedGithubHead, row.pushed);
      assert.equal(recovered.githubFollowUpReview, undefined);
      assert.equal(recovered.review?.revision, 'tree');
      assert.deepEqual(recovered.review?.checks, []);
      assert.equal(recovered.pendingPublication, undefined);
    } finally {
      journal.close();
    }
  });

  it('recovers a pending publication as blocked and commits the receipt with its confirmation', () => {
    let j = new Journal(dir);
    row.state = 'review';
    row.commitSha = 'revision';
    j.save(row);
    const pending = { op: 'push', sha: 'revision', action: 'push' as const };
    assert.throws(() => j.beginPublication(row, pending));
    j.reserve(row.owner, 'push', 'hash', row.id);
    j.beginPublication(row, pending);
    assert.throws(() => j.beginPublication(row, pending));
    j.close();
    j = new Journal(dir);
    try {
      const interrupted = j.get(row.owner, row.id);
      assert.equal(interrupted.state, 'blocked');
      assert.deepEqual(interrupted.pendingPublication, pending);
      assert.equal(j.prior(row.owner, 'push', 'hash')?.result, undefined);
      interrupted.state = 'review';
      interrupted.pendingPublication = undefined;
      j.save(interrupted, ['push']);
      assert.deepEqual(j.prior(row.owner, 'push', 'hash')?.result, { version: interrupted.version });
    } finally {
      j.close();
    }
  });
  it('marks interrupted checkout work for inspection without replaying pending turns', () => {
    let j = new Journal(dir);
    row.base = 'a'.repeat(40);
    row.history = [{ prompt: 'Task' }];
    row.queuedPrompt = 'next';
    row.queuedModel = 'other';
    row.queuedReasoningEffort = 'medium';
    j.save(row);
    j.save({ ...row, id: 'hosted', github: true });
    j.save({ ...row, id: 'starting', base: undefined });
    j.close();
    j = new Journal(dir);
    try {
      const interrupted = j.get('alice', row.id);
      assert.equal(interrupted.interruptedBase, row.base);
      assert.equal(interrupted.state, 'blocked');
      assert.equal(interrupted.queuedPrompt, undefined);
      assert.equal(interrupted.queuedModel, undefined);
      assert.equal(interrupted.queuedReasoningEffort, undefined);
      assert.match(interrupted.history[0].summary!, /interrupted/);
      for (const id of ['hosted', 'starting']) assert.equal(j.get('alice', id).interruptedBase, undefined);
    } finally {
      j.close();
    }
  });
  it('recovers interrupted edits in two explicit steps without trusting old checks or replaying actions', async () => {
    const source = join(dir, 'source');
    const configPath = join(dir, 'settings.json');
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args], {
        cwd: dir,
        windowsHide: true,
      });
    git('init', '-q', '-b', 'main', source);
    writeFileSync(join(source, 'example.md'), 'before');
    git('-C', source, 'add', 'example.md');
    git('-C', source, '-c', 'user.name=QA', '-c', 'user.email=test@example.test', 'commit', '-qm', 'initial');
    const grant = {
      id: 'demo',
      interactive: true,
      name: 'Example',
      source,
      users: ['alice'],
      test: 'true',
      branch: 'main',
    };
    const image = 'test@sha256:' + 'a'.repeat(64);
    writeFileSync(
      configPath,
      JSON.stringify({ directory: dir, image, model: row.model, enabled: true, targets: [grant] }),
    );
    row.policy = digest(JSON.stringify([row.model, image, grant]));
    const before = new CodeHost(configPath);
    try {
      const repo = before.repository(row);
      await repo.clone();
      const file = await repo.file('example.md');
      await repo.edit(file.path, 'after', file.revision);
      row.queuedPrompt = 'Do not run';
      before.journal.save(row);
    } finally {
      before.journal.close();
    }
    const after = new CodeHost(configPath);
    try {
      const interrupted = after.read('alice', row.id);
      const inspect = {
        requestId: 'inspect',
        action: 'snapshot',
        version: interrupted.version,
        revision: row.base,
      };
      const send = (body: typeof inspect, paired = true) =>
        after.mutate('alice', row.id, 'actions', body, paired);
      await assert.rejects(send(inspect, false), /paired client/);
      await assert.rejects(send({ ...inspect, revision: 'invalid' }), /Snapshot unavailable/);
      await send(inspect);
      await send(inspect);
      const snapshot = after.read('alice', row.id);
      assert.equal(snapshot.state, 'blocked');
      assert.equal(snapshot.queuedPrompt, undefined);
      assert.match(snapshot.review!.diff, /after/);
      assert.deepEqual(snapshot.review!.checks, []);
      const confirm = {
        requestId: 'confirm',
        version: snapshot.version,
        action: 'recover',
        revision: snapshot.review!.revision,
      };
      await assert.rejects(send({ ...confirm, version: interrupted.version }), /Session changed/);
      await send(confirm);
      const restored = after.read('alice', row.id);
      assert.equal(restored.state, 'review');
      assert.equal(restored.review?.revision, snapshot.review?.revision);
      assert.deepEqual(restored.review?.checks, []);
      await assert.rejects(
        send({ ...confirm, version: restored.version, action: 'commit', requestId: 'unverified' }),
        /Verify changes/,
      );
    } finally {
      after.journal.close();
    }
  });
});
