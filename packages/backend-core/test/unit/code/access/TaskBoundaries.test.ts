import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathFingerprint, targetLabel } from '../../../../src/infrastructure/code/workspace/RelatedRepositories.js';
import type { Grant, Task } from '../../../../src/modules/code/domain/Session.js';
import { digest } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { managedSession } from '../fixtures/ManagedSession.js';

function setup() {
  const { conversationHost, row, dir } = managedSession();
  const host = conversationHost();
  const config = host.config();
  const primary: Grant = {
    ...config.targets[0],
    repositoryGroup: 'calendar',
    allowFullAccess: true,
    interactive: true,
    baseBranches: ['develop'],
    allowChatCommit: true,
  };
  const widget = { ...primary, id: 'widget', name: 'Widget' };
  const third = {
    ...primary,
    id: 'alerts',
    name: 'Alerts',
    source: undefined,
    local: { deviceId: 'mac', label: 'Studio Mac', handle: 'alerts', revision: 'one' },
    repositoryPathHash: pathFingerprint('/projects/alerts'),
  };
  const setTargets = (targets: Grant[]) => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...config, targets }));
  };
  setTargets([primary, widget, third, { ...primary, id: 'private', users: ['bob'] }]);
  row.policy = digest(JSON.stringify([config.model, config.image, primary]));
  const launched: Task[] = [];
  host['launch'] = task => {
    launched.push(task);
    host.journal.save(task);
  };
  const close = () => {
    host.journal.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { host, launched, primary, row, setTargets, close };
}

describe('Workspace access across task and tool entry points', () => {
  it('keeps a chat unbound until the owner selects an approved repository', async () => {
    const { host, launched, close, setTargets } = setup();
    const prompt = 'Plan the change';
    try {
      const input = { requestId: 'chat', prompt, chatOnly: true };
      for (const extra of [{ targetId: 'demo' }, { accessMode: 'full' }, { allowDebug: true }]) {
        await assert.rejects(host.mutate('alice', undefined, 'create', { ...input, ...extra }, true), { status: 422 });
      }
      const chat = await host.mutate('alice', undefined, 'create', input, true);
      assert.equal(chat.chatOnly, true);
      const task = launched[0];
      assert.throws(() => host.repository(task), { status: 409 });
      assert.throws(() => host.read('bob', task.id));
      task.state = 'review';
      task.history.push({ prompt, summary: 'A plan' });
      host.journal.save(task);
      const request = { requestId: 'attach', prompt: 'Continue', version: task.version };
      const attach = (targetId: string) => host.mutate('alice', task.id, 'turns',
        { ...request, targetId, baseBranch: 'develop', accessMode: 'read' }, true);
      await assert.rejects(attach('private'), { status: 404 });
      await assert.rejects(host.mutate('alice', task.id, 'turns',
        { ...request, targetId: 'demo', accessMode: 'full' }, false), { status: 403 });
      const bound = await attach('widget');
      assert.equal(bound.id, task.id);
      assert.equal(bound.chatOnly, undefined);
      assert.equal(bound.targetId, 'widget');
      assert.equal(bound.accessMode, 'read');
      assert.equal(bound.baseBranch, 'develop');
      assert.equal(launched[1].history[0].summary, 'A plan');
      await assert.rejects(host.mutate('alice', task.id, 'turns',
        { requestId: 'change', prompt, version: bound.version, targetId: 'demo' }, true), { status: 409 });
      setTargets([]);
      await assert.rejects(host.mutate('alice', undefined, 'create', input, true), { status: 403 });
    } finally {
      close();
    }
  });

  it('prevents write-capable tools and implicit checks on a read-only session', async () => {
    const fixture = managedSession();
    const { host, tool, job } = fixture.groupFixture();
    try {
      job.row.accessMode = 'read';
      const before = { ...job.row };
      const guidance = await tool('repository_select', '', 'unrelated');
      assert.deepEqual(guidance, {
        current: job.row.repository, next: 'A checkout is already attached. Use list or read directly on this repository.',
      });
      assert.deepEqual(job.row, before);
      const forbidden = [
        'write', 'check', 'browser', 'workspace_command', 'git_sync', 'repository_branch',
        'repository_commit', 'repository_push', 'repository_draft', 'repository_pr',
        'github_checkout', 'github_operation', 'github_monitor', 'github_ready', 'github_merge',
      ];
      for (const action of forbidden) {
        await assert.rejects(tool(action), { status: 403, message: 'This session is read-only.' }, action);
      }
      let checks = 0;
      job.repo.check = async () => {
        checks++;
        return { name: 'test', status: 'passed', output: '' };
      };
      assert.equal(await host['checkTurn'](job, 'Explain the code'), undefined);
      assert.equal(await host['checkTurn'](job), undefined);
      assert.equal(checks, 0);
    } finally {
      host.journal.close();
      rmSync(fixture.dir, { recursive: true, force: true });
    }
  });

  it('enforces read-only scope through direct requests and rejects mode changes between turns', async () => {
    const { host, row, launched, close } = setup();
    try {
      row.accessMode = 'read';
      host.journal.save(row);
      const send = (kind: string, input: Record<string, unknown>) => host.mutate(row.owner, row.id, kind, {
        requestId: 'request-' + kind, version: row.version, prompt: 'Inspect the calendar', ...input,
      }, true);
      for (const input of [{ accessMode: 'full' }, { baseBranch: 'develop' }, { additionalTargetIds: ['widget'] }]) {
        await assert.rejects(send('turns', input), { status: 422 });
      }
      await assert.rejects(send('turns', { allowDebug: true }), { status: 403 });
      await assert.rejects(send('turns', { permissions: { autoApprove: true } }), { status: 403 });
      await assert.rejects(send('turns', { prompt: '@chrome tabs' }), { status: 403 });
      await assert.rejects(send('actions', { action: 'rerun' }), { status: 403 });
      await assert.rejects(send('actions', { action: 'commit' }), { status: 403 });
      await assert.rejects(send('terminal', {}), { status: 403 });
      assert.equal(launched.length, 0);
    } finally {
      close();
    }
  });

  it('invalidates an existing task when its account owner lowers GitHub access', () => {
    const { host, row, primary, setTargets, close } = setup();
    try {
      setTargets([{
        ...primary,
        github: { account: true, repository: 'example/calendar', paired: true, allowMerge: true },
      }]);
      const initial = host.githubSettings(row.owner);
      const saved = host.githubSettings(row.owner, { version: initial.version, level: 'maintain', repositories: {} });
      const config = host.config();
      row.policy = digest(JSON.stringify([config.model, config.image, host.grant(row.owner, primary.id)]));
      assert.equal(host.authorize(row).github?.access, 'maintain');
      host.githubSettings(row.owner, { version: saved.version, level: 'read', repositories: {} });
      assert.equal(host.grant(row.owner, primary.id).github?.access, 'read');
      assert.throws(() => host.authorize(row), { status: 403, message: 'Repository grant changed' });
    } finally {
      close();
    }
  });

  it('binds full access to the initiating paired device and excludes delegated tasks', async () => {
    const { host, primary, launched, close } = setup();
    try {
      const input = { requestId: 'new', accessMode: 'full', targetId: primary.id, prompt: 'Inspect', baseBranch: 'develop' };
      const start = (paired: boolean, deviceKey?: string, parentTaskId?: string) =>
        host.mutate('alice', undefined, 'create', input, paired, undefined, { deviceKey, parentTaskId });
      await assert.rejects(start(false, 'device'), { status: 403 });
      await assert.rejects(start(true), { status: 403 });
      await assert.rejects(start(true, 'device', 'parent'), { status: 403 });
      const result = await start(true, 'device');
      const row = host.read('alice', result.id);
      assert.equal(row.accessDevice, 'device');
      assert.equal(host.authorize(row).branch, 'develop');
      assert.equal(host.grant('alice', primary.id).branch, 'main');
      await assert.rejects(host.mutate('alice', row.id, 'turns', {
        requestId: 'other', version: row.version, prompt: 'Follow up',
      }, true, undefined, { deviceKey: 'different' }), { status: 403 });
      assert.equal(launched.length, 1);
    } finally {
      close();
    }
  });

  it('restricts related work by owner, target, exact path, current access and inherited read mode', async () => {
    const { host, primary, row, launched, setTargets, close } = setup();
    try {
      row.state = 'running';
      row.actor = 'agent';
      row.run = 'work';
      row.accessMode = 'read';
      row.additionalTargetIds = ['widget'];
      const job = {
        row, repo: host.repository(row), abort: new AbortController(),
        repositories: { paired: true, verify: async () => undefined },
      };
      host['jobs'].set('conversation', job);
      host['jobs'].set(row.id, job);
      const call = (action: string, path = '') => host['executeWorkspace']({
        actor: 'agent', runId: 'work', conversation: 'conversation',
        args: { action, path, content: 'Inspect the calendar', revision: '' },
      });
      type Label = ReturnType<typeof targetLabel>;
      const listed = await call('repository_list') as { current: Label; targets: Label[] };
      assert.deepEqual(listed.targets.map(target => target.id), ['widget']);
      for (const target of [listed.current, ...listed.targets]) {
        assert.equal(target.canCommit, false);
      }
      for (const path of ['alerts', '/projects/alerts', 'private']) {
        await assert.rejects(call('repository_start', path), { status: 403 });
      }
      await call('repository_start', 'widget');
      assert.equal(launched.length, 1);
      assert.equal(launched[0].accessMode, 'read');
      assert.equal(launched[0].parentTaskId, row.id);
      assert.equal(host.relatedTasks(row).length, 1);
      assert.deepEqual(host.relatedTasks({ ...row, additionalTargetIds: [] }), []);
      setTargets([primary]);
      assert.deepEqual(host.relatedTasks(row), []);
      await assert.rejects(call('repository_start', 'widget'), { status: 403 });
    } finally {
      close();
    }
  });
});
