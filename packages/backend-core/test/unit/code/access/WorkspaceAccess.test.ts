import assert from 'node:assert/strict';
import { targetLabel } from '../../../../src/infrastructure/code/workspace/RelatedRepositories.js';
import {
  allowedTargets,
  checkMode,
  readActions,
  taskOptions,
  workspaceOptions,
} from '../../../../src/infrastructure/code/workspace/WorkspaceAccess.js';
import type { Grant, Task } from '../../../../src/modules/code/domain/Session.js';

const primary: Grant = {
  id: 'calendar',
  name: 'Calendar',
  branch: 'main',
  users: ['alice'],
  test: 'test',
  repositoryGroup: 'planning',
  interactive: true,
  allowFullAccess: true,
};

const task: Task = {
  id: 'test-task',
  owner: 'alice',
  targetId: primary.id,
  repository: primary.name,
  branch: 'feature/agenda',
  host: 'Managed Docker',
  model: 'test',
  policy: 'v1',
  title: 'Plan the week',
  version: 1,
  state: 'review',
  updatedAt: '',
  message: '',
  comments: [],
  checkpoints: [],
  history: [],
};

describe('Task workspace options', () => {
  it('requires all three conditions for full access and never makes it the default', () => {
    for (const interactive of [true, false]) {
      for (const allowFullAccess of [true, false]) {
        for (const paired of [true, false]) {
          const host = { ...primary, interactive, allowFullAccess };
          const { accessModes } = workspaceOptions(host, [], paired);
          const request = () => taskOptions({ accessMode: 'full' }, host, [], paired);
          assert.equal(taskOptions({}, host, [], paired).accessMode, undefined);
          assert.equal(taskOptions({ accessMode: 'read' }, host, [], paired).accessMode, 'read');
          if (interactive && allowFullAccess && paired) {
            assert.deepEqual(accessModes, ['read', 'workspace', 'full']);
            assert.equal(request().accessMode, 'full');
          } else {
            assert.deepEqual(accessModes, ['read', 'workspace']);
            assert.throws(request, { status: 403 });
          }
        }
      }
    }
    for (const accessMode of ['system', 'FULL', true, null, ['full']]) {
      assert.throws(() => taskOptions({ accessMode }, primary, [], true), { status: 403 });
    }
  });

  it('offers only distinct approved managed branches and fixes a local checkout to its grant base', () => {
    const host = { ...primary, baseBranches: ['main', 'develop', 'release/stable', 'develop', 'refs/heads/x', '..'] };
    assert.deepEqual(workspaceOptions(host, [], false).baseBranches, ['main', 'develop', 'release/stable']);
    assert.equal(taskOptions({}, host, [], true).baseBranch, 'main');
    assert.equal(taskOptions({ baseBranch: 'develop' }, host, [], true).baseBranch, 'develop');
    const local = {
      ...host,
      local: { deviceId: 'one', label: 'One', handle: 'calendar', revision: 'initial' },
    };
    assert.deepEqual(workspaceOptions(local, [], true).baseBranches, ['main']);
    assert.throws(() => taskOptions({ baseBranch: 'develop' }, local, [], true), { status: 422 });
    for (const baseBranch of ['main ', 'main~2', 'DEVELOP', '', false, null]) {
      assert.throws(() => taskOptions({ baseBranch }, host, [], true), { status: 422 });
    }
  });

  it('distinguishes omitted, explicitly empty and narrowed scopes and respects later revocation', () => {
    const widget = { ...primary, id: 'widget' };
    const agenda = { ...primary, id: 'agenda' };
    const privateRepo = { ...primary, id: 'other', repositoryGroup: 'separate' };
    const grants = [primary, widget, agenda, privateRepo];
    assert.deepEqual(workspaceOptions(primary, grants, true).relatedTargetIds, ['widget', 'agenda']);
    assert.deepEqual(allowedTargets(task, primary, grants), [widget, agenda]);
    assert.deepEqual(allowedTargets({ ...task, additionalTargetIds: [] }, primary, grants), []);
    const selected = { ...task, additionalTargetIds: ['agenda'] };
    assert.deepEqual(allowedTargets(selected, primary, grants), [agenda]);
    assert.deepEqual(allowedTargets(selected, primary, [primary, widget]), []);
    assert.deepEqual(allowedTargets(selected, primary, [{ ...agenda, repositoryGroup: 'separate' }]), []);
    assert.deepEqual(allowedTargets(task, { ...primary, repositoryGroup: undefined }, grants), []);
    for (const additionalTargetIds of [['calendar'], ['widget', 'widget'], ['other'], ['missing'], [42], null, 'agenda']) {
      assert.throws(() => taskOptions({ additionalTargetIds }, primary, grants, true), { status: 403 });
    }
  });

  it('permits explicit groups of one, three, eight or sixteen repositories and rejects a seventeenth', () => {
    const targets = Array.from({ length: 16 }, (_, index) => ({ ...primary, id: 'app-' + index }));
    const ids = targets.map(({ id }) => id);
    for (const count of [0, 2, 7, 15]) {
      const selection = ids.slice(0, count);
      const scope = taskOptions({ additionalTargetIds: selection }, primary, targets, true);
      assert.deepEqual(scope.additionalTargetIds, selection);
      assert.deepEqual(allowedTargets({ ...task, ...scope }, primary, targets), targets.slice(0, count));
    }
    assert.throws(() => taskOptions({ additionalTargetIds: ids }, primary, targets, true), { status: 403 });
  });
});

describe('Read-only workspace policy', () => {
  const readOnly: Task = { ...task, accessMode: 'read' };

  it('only advertises publication when the session and the grant both allow it', () => {
    const grant = {
      ...primary,
      github: { repository: 'example/calendar', allowChatDraft: true, allowChatReady: true, paired: true },
    };
    for (const mode of ['read', 'workspace', 'full', undefined] as const) {
      const label = targetLabel(grant, true, mode);
      assert.equal(label.canCommit, mode !== 'read');
      assert.equal(label.canPush, mode !== 'read');
      assert.equal(label.canDraft, mode !== 'read');
      assert.equal(label.canOpenPR, mode !== 'read');
      assert.equal(targetLabel(primary, true, mode).canPush, false);
    }
  });

  it('preserves conversation, inspection and GAIA notes while denying any new mutation route by default', () => {
    for (const kind of ['create', 'turns', 'queue', 'steer', 'stop']) {
      assert.doesNotThrow(() => checkMode(readOnly, kind, {}));
    }
    assert.doesNotThrow(() => checkMode(readOnly, 'actions', { action: 'comment' }));
    for (const kind of ['terminal', 'browser', 'shell', 'rebase', 'debug', 'files', 'unknown']) {
      assert.throws(() => checkMode(readOnly, kind, { action: 'comment' }), { status: 403 });
    }
    for (const action of ['restore', 'stageHunk', 'unstage', 'rerun', 'commit', 'push', 'draft', 'ready', 'merge']) {
      assert.throws(() => checkMode(readOnly, 'actions', { action }), { status: 403 });
      assert.doesNotThrow(() => checkMode(task, 'actions', { action }));
    }
  });

  it('denies debug, editing and permission escalation even on otherwise permitted calls', () => {
    for (const input of [{ agentEdits: true }, { delegation: 'standard' }, { allowDebug: true }, { permissions: {} }]) {
      for (const kind of ['create', 'turns', 'steer', 'queue']) {
        assert.throws(() => checkMode(readOnly, kind, input), { status: 403 });
      }
    }
    for (const action of ['list', 'read', 'diff', 'github_list', 'repository_list', 'repository_status', 'report']) {
      assert.ok(readActions.has(action), action);
    }
  });
});
