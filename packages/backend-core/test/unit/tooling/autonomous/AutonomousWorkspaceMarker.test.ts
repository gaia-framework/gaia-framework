import assert from 'node:assert/strict';
import sinon from 'sinon';
import type { WorkspaceRun } from '../../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import { readAutonomousWorkspaceMarker } from '../../../acceptance/runs/AutonomousWorkspaceMarker.ts';

describe('Autonomous workspace marker observations', () => {
  const runId = 'new-run';
  const path = '/workspace/uncertain.started';

  it('accepts an actual marker only from the current active Run and unchanged generation', async () => {
    const current = workspace();
    const getWorkspace = sinon.stub().resolves(current);
    const readText = sinon.stub().resolves('started\n');

    assert.deepEqual(await readAutonomousWorkspaceMarker(runId, path, { getWorkspace, readText }),
      { workspace: current, text: 'started\n' });
    sinon.assert.calledTwice(getWorkspace);
    sinon.assert.calledOnceWithExactly(readText, current.runnerId, path);
  });

  for (const state of [
    { status: 'starting' as const },
    { status: 'deleting' as const },
    { status: 'retained' as const },
    { parentRunId: 'previous-run' },
    { runnerId: undefined },
  ]) {
    it(`waits through transitional or previous-Run state ${JSON.stringify(state)}`, async () => {
      const current = workspace(state);
      const getWorkspace = sinon.stub().resolves(current);
      const readText = sinon.stub();
      assert.deepEqual(await readAutonomousWorkspaceMarker(runId, path, { getWorkspace, readText }), { workspace: current });
      sinon.assert.notCalled(readText);
    });
  }

  for (const detail of ['container old-runner is not running', 'No such container: old-runner']) {
    it(`polls a fresh authorized generation after Docker reports ${detail}`, async () => {
      const old = workspace({ runnerId: 'old-runner' });
      const current = workspace({ runnerId: 'new-runner', generation: 6 });
      const getWorkspace = sinon.stub().onFirstCall().resolves(old);
      getWorkspace.onSecondCall().resolves(current);
      getWorkspace.onThirdCall().resolves(current);
      const readText = sinon.stub().onFirstCall().rejects(new Error(`Disposable Docker command failed (1): Error response from daemon: ${detail}`));
      readText.onSecondCall().resolves('started\n');

      assert.deepEqual(await readAutonomousWorkspaceMarker(runId, path, { getWorkspace, readText }), { workspace: old });
      assert.deepEqual(await readAutonomousWorkspaceMarker(runId, path, { getWorkspace, readText }),
        { workspace: current, text: 'started\n' });
      assert.deepEqual(readText.args, [['old-runner', path], ['new-runner', path]]);
    });
  }

  for (const error of [
    new Error('Disposable Docker command exceeded its 120-second deadline'),
    new Error('Error response from daemon: container unrelated-runner is not running'),
    new Error('Error response from daemon: No such container: runner-other'),
    new Error('Read denied: EACCES'),
  ]) {
    it(`preserves other read failures: ${error.message}`, async () => {
      const getWorkspace = sinon.stub().resolves(workspace());
      const readText = sinon.stub().rejects(error);
      await assert.rejects(readAutonomousWorkspaceMarker(runId, path, { getWorkspace, readText }), error);
      sinon.assert.calledOnce(readText);
    });
  }

  for (const changed of [
    { runnerId: 'replacement', generation: 6 },
    { generation: 6 },
    { status: 'retained' as const },
    { parentRunId: 'another-run' },
    { userId: 'another-owner' },
  ]) {
    it(`rejects a stale marker if the post-read observation changes ${JSON.stringify(changed)}`, async () => {
      const current = workspace(changed);
      const getWorkspace = sinon.stub().onFirstCall().resolves(workspace());
      getWorkspace.onSecondCall().resolves(current);
      const readText = sinon.stub().resolves('started\n');
      assert.deepEqual(await readAutonomousWorkspaceMarker(runId, path, { getWorkspace, readText }), { workspace: current });
    });
  }

  it('keeps a missing marker pending on a stable active generation', async () => {
    const current = workspace();
    const getWorkspace = sinon.stub().resolves(current);
    const readText = sinon.stub().resolves(undefined);
    assert.equal((await readAutonomousWorkspaceMarker(runId, path, { getWorkspace, readText })).text, undefined);
  });
});

function workspace(overrides: Partial<WorkspaceRun> = {}): WorkspaceRun {
  return { id: 'workspace', userId: 'owner', status: 'running', parentRunId: 'new-run', runnerId: 'runner', generation: 5,
    runnerImage: 'unchanged-fixture-image', runnerProvider: 'docker', createdAt: new Date(0), ...overrides };
}
