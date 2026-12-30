import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  canDraft, publicationSteps, draftTitle, groupTargets, pathFingerprint, resolveTarget, taskStatus,
} from '../../../../src/infrastructure/code/workspace/RelatedRepositories.js';
import type { Grant, Task } from '../../../../src/modules/code/domain/Session.js';
import { digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Repository tools in a foreground coding task', () => {
  const parent: Grant = {
    id: 'api', name: 'API', branch: 'main', repositoryGroup: 'calendar', users: ['alice'], test: 'test',
  };
  const desktop: Grant = {
    ...parent, id: 'desktop', name: 'Desktop', branch: 'develop',
    repositoryPathHash: pathFingerprint('C:/Projects/Calendar'),
    local: { deviceId: 'test', label: 'Computer', handle: 'desktop', revision: 'initial', keyFile: '/private/key' },
  };

  it('resolves only unique configured identities, never descendants or guessed roots', () => {
    const targets = groupTargets(parent, [parent, desktop, { ...desktop, id: 'other', repositoryGroup: 'different' }]);
    assert.deepEqual(targets, [desktop]);
    assert.equal(resolveTarget(targets, 'desktop'), desktop);
    assert.equal(resolveTarget(targets, 'c:\\projects\\calendar\\'), desktop);
    assert.throws(() => resolveTarget(targets, 'C:/Projects/Calendar/nested'));
    assert.throws(() => resolveTarget(targets, 'C:/Projects/Calendar/../private'));
    assert.throws(() => resolveTarget([...targets, { ...desktop, id: 'alias' }], 'C:/Projects/Calendar'));
    assert.notEqual(pathFingerprint('/Projects/MyApp'), pathFingerprint('/projects/myapp'));
    assert.deepEqual(groupTargets({ ...parent, repositoryGroup: undefined }, targets), []);
  });

  it('requires a current complete review, passing checks and explicit grant to publish a draft', () => {
    const grant = { ...parent, github: { repository: 'example/api', allowChatDraft: true } };
    assert.equal(canDraft(grant, true), false);
    assert.equal(canDraft(grant, false), true);
    assert.equal(canDraft(parent, false), false);
    assert.throws(() => draftTitle('ok\nmore'));
    const { row, dir } = managedSession();
    try {
      row.github = true;
      row.state = 'review';
      row.review = { base: 'start', revision: 'tree', diff: '', files: [{ path: 'sample', status: 'M' }], checks: [], truncated: false };
      assert.throws(() => publicationSteps(row, 'tree', 'draft'));
      row.review.checks = [{ status: 'passed', name: 'test', output: 'private' }];
      assert.deepEqual(publicationSteps(row, 'tree', 'commit'), ['commit']);
      assert.deepEqual(publicationSteps(row, 'tree', 'push'), ['commit', 'push']);
      assert.deepEqual(publicationSteps(row, 'tree', 'draft'), ['commit', 'push', 'draft']);
      assert.throws(() => publicationSteps(row, 'old', 'draft'));
      assert.throws(() => publicationSteps({ ...row, staged: 'other' }, 'tree', 'draft'));
      row.pushed = row.commitSha = 'commit';
      row.commitRevision = 'tree';
      assert.deepEqual(publicationSteps(row, 'tree', 'draft'), ['draft']);
      assert.equal(JSON.stringify(taskStatus(row)).includes('private'), false);
      row.pullRequest = 'https://github.com/example/api/pull/3';
      assert.throws(() => publicationSteps(row, 'tree', 'draft'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('settles a stop during the draft preflight without creating a pending write', async () => {
    const { row, dir, conversationHost } = managedSession();
    const host = conversationHost();
    const abort = new AbortController();
    try {
      row.state = 'running';
      row.review = { base: 'start', revision: 'tree', diff: '', files: [], checks: [], truncated: false };
      const repo = host.repository(row);
      repo.tree = async () => {
        row.state = 'stopping';
        abort.abort();
        return 'tree';
      };
      await host['finishPublicationSteps']({ row, repo, abort }, { goal: 'draft', title: 'Example' });
      assert.equal(row.state, 'stopped');
      assert.equal(row.pendingPublication, undefined);
      assert.equal(row.history.at(-1)?.summary, row.message);
    } finally {
      host.journal.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('isolates child sessions, deduplicates launches, and hides revoked targets', async () => {
    const fixture = managedSession();
    const host = fixture.conversationHost();
    const { row, dir } = fixture;
    const config = host.config();
    const setTargets = (targets: Grant[]) => writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...config, targets }));
    const primary = { ...parent, source: dir, id: row.targetId };
    const other = { ...primary, id: 'mobile', name: 'Mobile' };
    setTargets([primary, other, { ...other, id: 'private', users: ['bob'] }]);
    row.policy = digest(JSON.stringify([config.model, config.image, primary]));
    row.state = 'running';
    row.actor = 'agent';
    row.run = 'work';
    const started: Task[] = [];
    let revoked = false;
    const job = {
      row, repo: host.repository(row), abort: new AbortController(),
      repositories: { paired: true, verify: async () => { if (revoked) throw new Error('Revoked'); } },
    };
    host['jobs'].set('conversation', job);
    host['jobs'].set(row.id, job);
    host['launch'] = task => { started.push(task); host.journal.save(task); };
    const call = (action: string, path = '', content = '', revision = '') => host['executeWorkspace']({
      actor: 'agent', runId: 'work', conversation: 'conversation', args: { action, path, content, revision },
    });
    try {
      const list = JSON.stringify(await call('repository_list'));
      assert.ok(list.includes('mobile') && !list.includes('private') && !list.includes(dir));
      await assert.rejects(call('repository_start', 'private', 'Edit data'));
      await assert.rejects(call('repository_start', 'mobile', 'Edit data', 'main'));
      const start = () => call('repository_start', 'mobile', 'Update mobile', 'feature/mobile');
      await Promise.all([start(), start()]);
      assert.equal(started.length, 1);
      assert.equal(started[0].parentTaskId, row.id);
      assert.equal(started[0].branchName, 'feature/mobile');
      assert.equal(host.relatedTasks(row)[0].id, started[0].id);
      const report = () => call('report', '', 'Ready');
      assert.equal((await report() as { status: string }).status, 'repositories_pending');
      started[0].state = 'review';
      host.journal.save(started[0]);
      assert.equal((await report() as { status: string }).status, 'repositories_pending');
      await call('repository_status', 'mobile');
      assert.deepEqual(await report(), { received: true });
      await assert.rejects(call('repository_followup', 'mobile', 'Update', '0'));
      const task = started[0];
      const revalidate = async () => { host['jobs'].set(task.id, job); };
      await assert.rejects(host.mutate(row.owner, task.id, 'turns', {
        requestId: 'follow-up-race', version: task.version, prompt: 'Update again',
      }, true, undefined, { parentTaskId: row.id, revalidate }), /Session changed/);
      assert.equal(started.length, 1);
      host['jobs'].delete(task.id);
      revoked = true;
      await assert.rejects(call('repository_list'));
      setTargets([primary]);
      assert.deepEqual(host.relatedTasks(row), []);
    } finally {
      host.journal.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
