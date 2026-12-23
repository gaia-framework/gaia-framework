import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CommandJournal } from '../../runtime/CommandJournal.js';
import { WorkspaceCommandDispatcher } from '../../runtime/WorkspaceCommandDispatcher.js';
import { localSupervisorConfiguration } from './LocalSupervisorConfiguration.js';
import { gitDeliveryCheck, LocalGitDelivery, receiveBundle } from './LocalGitFiles.js';

import { cloneIntent } from '../protocol/ManagedGitClone.js';
import { localGitBundle, MAX_LOCAL_BUNDLE_BYTES } from '../protocol/LocalGitBundle.js';
import { bundleBytes, fetchDelivery, pushBaselines } from '../protocol/ManagedGitRemote.js';
import { workloadConfiguration } from '../workload/WorkloadConfiguration.js';
import { parseConfiguration } from '../supervisor/SupervisorConfiguration.js';

test('stages local Git before the first-frame deadline and rechecks authority at delivery', async () => {
  const order: string[] = [];
  const prepare = async () => {
    order.push('grant');
    return () => { order.push('write'); };
  };
  const machine = await gitDeliveryCheck(undefined, prepare);
  assert.equal(machine, prepare);
  assert.deepEqual(order, []);
  const local = await gitDeliveryCheck(new LocalGitDelivery(), prepare);
  assert.deepEqual(order, ['grant']);
  (await local())();
  assert.deepEqual(order, ['grant', 'write']);
});

test('only Local Docker accepts Docker-host callbacks and ephemeral credentials', () => {
  const binding = { GAIA_LOCAL_DOCKER: 'true', RUN_ID: randomUUID(), RUN_TOKEN: 'fixture-run-token',
    RUN_TOKEN_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(),
    BACKEND_HTTP_URL: 'http://host.docker.internal:3001/api/v1', BACKEND_WS_URL: 'ws://host.docker.internal:3001/runner' };
  const ephemeral = localSupervisorConfiguration(binding);
  assert.equal(ephemeral.generation, 1);
  assert.equal(ephemeral.refreshToken, undefined);
  const durable = localSupervisorConfiguration({ ...binding, RUN_GENERATION: '3', RUN_REFRESH_TOKEN: 'fixture-refresh-token' });
  assert.equal(durable.generation, 3);
  assert.equal(durable.refreshToken, 'fixture-refresh-token');
  const { localDocker, artifactTotalBytes, ...machine } = durable;
  assert.equal(artifactTotalBytes, 250 * 1024 * 1024);
  for (const bytes of [0, 8192, 350 * 1024 * 1024]) {
    assert.equal(localSupervisorConfiguration({ ...binding, GAIA_LOCAL_ARTIFACT_TOTAL_BYTES: String(bytes) }).artifactTotalBytes, bytes);
  }
  for (const invalid of ['', '-1', '1.5', '1e4', '1MiB', '9007199254740992']) {
    assert.throws(() => localSupervisorConfiguration({ ...binding, GAIA_LOCAL_ARTIFACT_TOTAL_BYTES: invalid }));
  }
  assert.equal(localDocker, true);
  assert.throws(() => parseConfiguration(machine));
  assert.doesNotThrow(() => parseConfiguration({ ...machine, httpUrl: 'https://test.example', websocketUrl: 'wss://test.example/runner' }));
  for (const overrides of [{ RUN_GENERATION: '1' }, { RUN_REFRESH_TOKEN: 'fixture' }, { GAIA_LOCAL_DOCKER: 'false' },
    { RUN_TOKEN_EXPIRES_AT: '2000-01-01T00:00:00Z' }, { BACKEND_HTTP_URL: 'file:///test' }, { GAIA_ISOLATED_WORKLOAD: 'true' }]) {
    assert.throws(() => localSupervisorConfiguration({ ...binding, ...overrides }));
  }
  const env = { GAIA_LOCAL_DOCKER: 'true', GAIA_ISOLATED_WORKLOAD: 'true', GAIA_WORKSPACE_ID: binding.RUN_ID, GAIA_WORKSPACE_GENERATION: '3' };
  assert.deepEqual(workloadConfiguration(env).binding, { workspaceId: binding.RUN_ID, generation: 3 });
  for (const name of ['RUN_TOKEN', 'RUN_REFRESH_TOKEN', 'BACKEND_HTTP_URL', 'BACKEND_WS_URL', 'VNC_PASSWORD']) {
    assert.throws(() => workloadConfiguration({ ...env, [name]: 'fixture' }));
  }
});

test('ephemeral receipts bind active Git commands without enabling durable shell commands', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'gaia-git-journal-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  let invoked = 0;
  const id = '4'.repeat(64), request = { id, action: 'git_clone', payload: { repoUrl: 'https://github.com/owner/private' } };
  const dispatcher: WorkspaceCommandDispatcher = new WorkspaceCommandDispatcher({
    async handleMessage(action, context) {
      ++invoked;
      if (action.action === 'git_clone') {
        const state = await dispatcher.execute({ id: 'check', action: 'command_status', payload: { commandId: id } });
        assert.equal((state.payload as { status: string }).status, 'running');
        assert.match((state.payload as { requestHash: string }).requestHash, /^[a-f0-9]{64}$/);
        const cancel = await dispatcher.execute({ id: 'cancel', action: 'exec_cancel', payload: { commandId: id } });
        assert.equal(cancel.success, true);
        assert.equal(context.env.abortSignal?.aborted, true);
      }
      context.sendResp({ id: action.id, action: action.action, success: true });
    }
  }, { rootDir: temp }, undefined, new CommandJournal(join(temp, 'private')));
  assert.equal((await dispatcher.execute(request)).success, true);
  assert.equal((await dispatcher.execute(request)).success, true);
  assert.equal(invoked, 1);
  assert.equal((await dispatcher.execute({ id: 'late', action: 'exec_cancel', payload: { commandId: id } })).success, false);
  assert.equal((await dispatcher.execute({ id: 'other', action: 'exec_cancel', payload: { commandId: 'shell' } })).success, false);
  assert.equal((await dispatcher.execute({ id, action: 'git_push', payload: {} })).error, 'command_id_conflict');
  const shell = { id: 'shell', action: 'exec', payload: { command: 'echo hi' } };
  assert.equal((await dispatcher.execute({ ...shell, payload: { ...shell.payload, async: true } })).success, false);
  await dispatcher.execute(shell);
  await dispatcher.execute(shell);
  assert.equal(invoked, 3);
});

test('local clone destinations support nested paths without changing managed Machine rules', () => {
  const intent = { repoUrl: 'https://github.com/example/repo', directory: 'team/repo' };
  assert.deepEqual(cloneIntent(intent, true), intent);
  const absolute = { ...intent, directory: '/workspace/team/repo', branch: 'release/a+b' };
  assert.deepEqual(cloneIntent(absolute, true), absolute);
  assert.throws(() => cloneIntent(absolute));
  assert.throws(() => cloneIntent(intent));
  for (const directory of ['../repo', '/repo', 'repo/../other', 'team\\repo', 'a'.repeat(4097)]) {
    assert.throws(() => cloneIntent({ ...intent, directory }, true));
  }
});

test('only a bounded list of advertised Git object IDs can supplement a local push', () => {
  const oid = 'a'.repeat(40);
  assert.equal(pushBaselines(Array(256).fill(oid)).length, 256);
  for (const invalid of [[], Array(257).fill(oid), 'main', ['--all'], ['HEAD'], [oid, 'topic'], [123]]) {
    assert.throws(() => pushBaselines(invalid));
  }
});

test('local Git snapshots stay private until delivery and cannot be confused with an inline bundle', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-git-snapshot-')), shared = join(root, 'shared');
  const delivery = new LocalGitDelivery(shared);
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(shared);
  const source = join(root, 'input');
  const bytes = Buffer.alloc(9 * 1024 * 1024, 42);
  await writeFile(source, bytes);
  const descriptor = await delivery.stage(source);
  assert.deepEqual(await readdir(shared), []);
  await assert.rejects(delivery.publish(() => { throw new Error('revoked'); }), /revoked/);
  assert.deepEqual(await readdir(shared), []);
  assert.throws(() => bundleBytes(descriptor));
  for (const override of [{ fileId: '../file' }, { sha256: 'wrong' }, { bytes: MAX_LOCAL_BUNDLE_BYTES + 1 }, { token: 'unexpected' }]) {
    assert.throws(() => localGitBundle({ ...descriptor, ...override }));
  }
  const preparation = { action: 'git_fetch', intent: { repoUrl: 'https://github.com/example/repo' },
    remote: 'origin', repositorySha256: 'e'.repeat(64), tracking: {} };
  const transfer = { preparation, branch: 'main', oid: 'a'.repeat(40), contents: descriptor };
  assert.throws(() => fetchDelivery(transfer));
  assert.deepEqual(fetchDelivery(transfer, true), transfer);
  assert.equal(fetchDelivery({ ...transfer, fetchedHeads: 2 }, true).fetchedHeads, 2);
  for (const fetchedHeads of [0, 1.5, 257]) assert.throws(() => fetchDelivery({ ...transfer, fetchedHeads }, true));
  await delivery.publish(() => {});
  const target = join(root, 'workspace');
  await receiveBundle(descriptor, target, 'supervisor', shared);
  assert.deepEqual(await readFile(target), bytes);
  const issued = join(shared, descriptor.fileId);
  await writeFile(issued, 'changed');
  await assert.rejects(receiveBundle(descriptor, join(root, 'changed'), 'supervisor', shared), /changed/);
  if (process.platform === 'linux') {
    await unlink(issued);
    await symlink(source, issued);
    await assert.rejects(receiveBundle(descriptor, join(root, 'linked'), 'workload', shared));
  }
  await delivery.dispose();
  assert.deepEqual(await readdir(shared), []);
});
