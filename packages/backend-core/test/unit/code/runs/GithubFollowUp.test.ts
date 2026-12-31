import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { startActivity } from '../../../../src/modules/code/domain/Activity.js';
import type { Review } from '../../../../src/modules/code/domain/Session.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Code follow-ups on a published branch', () => {
  const sha = 'c'.repeat(40);
  const review: Review = {
    base: 'a'.repeat(40),
    revision: 'b'.repeat(40),
    diff: '',
    files: [],
    truncated: false,
    checks: [{ name: 'workspace', output: '', status: 'passed' }],
  };

  let session: ReturnType<typeof managedSession>;
  let current: ReturnType<typeof session.groupFixture>;

  beforeEach(() => {
    session = managedSession();
    current = session.groupFixture();
    const { job, host } = current;
    Object.assign(job.row, {
      base: review.base,
      github: true,
      commitSha: sha,
      pushed: sha,
      commitRevision: review.revision,
      lastTurn: { start: review.base, end: review.revision },
    });
    job.row.history[0].activity = startActivity('attempt');
    host.journal.save(job.row);
    job.repo.tree = async () => review.revision;
    host['notifyOwner'] = async () => {};
  });

  afterEach(() => {
    current.host.journal.close();
    rmSync(session.dir, { recursive: true, force: true });
  });

  function installLookup(revalidate = async () => {}) {
    const { host, job } = current;
    Object.assign(job, { github: { review, paired: true, revalidate } });
    let reads = 0;
    // Simulate the narrow read capability without a credential or a remote repository.
    Object.defineProperty(host, 'publisher', { value: () => ({
      ci: async () => {
        reads++;
        return { sha, state: 'unknown', checks: [], truncated: false };
      },
    }) });
    return () => reads;
  }

  it('does not let a side chat update the live task or choose a different target', async () => {
    const { host, job, tool } = current;
    const reads = installLookup();
    const before = host.read(job.row.owner, job.row.id);
    job.side = true;
    await assert.rejects(tool('github_status'), /main task/);
    assert.deepEqual(host.read(job.row.owner, job.row.id), before);
    job.side = false;
    const invalid = { unavailable: 'Only this task is available. For this task, retry with empty path, revision and content.' };
    assert.deepEqual(await tool('github_review', 'ready', 'elsewhere'), invalid);
    assert.deepEqual(await tool('github_status', 'other commit'), invalid);
    assert.equal(reads(), 0);
  });

  it('withholds late results after revocation or a change to the checkout', async () => {
    const { job, tool } = current;
    let calls = 0;
    const reads = installLookup(async () => {
      if (++calls === 2) throw new Error('Pairing revoked');
    });
    await assert.rejects(tool('github_status'), /Pairing revoked/);
    assert.equal(reads(), 1);
    let lookups = 0;
    job.repo.tree = async () => (++lookups === 1 ? review.revision : 'changed');
    assert.deepEqual(await tool('github_status'), {
      unavailable: 'The checkout changed. Review the current revision first.',
    });
    assert.equal(reads(), 2);
  });

  it('keeps the last diff and workspace checks on a status turn with no new commands', async () => {
    const { host, job, tool } = current;
    const reads = installLookup();
    let commands = 0;
    job.repo.check = async () => {
      commands++;
      return review.checks[0];
    };
    host['agent'] = async active => {
      await tool('github_status');
      active.summary = 'No hosted checks reported.';
    };
    await host['perform'](job, 'Did CI pass?');
    assert.equal(reads(), 1);
    assert.equal(commands, 0);
    assert.equal(job.row.state, 'review');
    assert.deepEqual(job.row.review, review);
    assert.deepEqual(job.row.lastTurn, { start: review.base, end: review.revision });
    assert.equal(job.row.history.at(-1)?.summary, 'No hosted checks reported.');
  });
});
