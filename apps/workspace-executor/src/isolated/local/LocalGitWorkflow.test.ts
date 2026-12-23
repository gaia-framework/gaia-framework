import assert from 'node:assert/strict';
import childProcess, { execFile, type ExecFileOptionsWithStringEncoding } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import type { ActionResponse } from '@gaia-framework/action-executor-core';
import { managedGitEnvironment } from '../../utils/ManagedGitCommand.js';
import { bundleLocalClone } from './LocalGitClone.js';
import { LocalGitDelivery } from './LocalGitFiles.js';
import { ISOLATED_CLONE } from '../protocol/ManagedGitClone.js';
import { GIT_REMOTE_PREPARE, type RemoteGitAction } from '../protocol/ManagedGitRemote.js';
import { ManagedGitRemoteTransport } from '../supervisor/git/ManagedGitRemoteTransport.js';
import { WorkloadActionClient } from '../transport/WorkloadActionClient.js';
import { createWorkloadActions } from '../workload/createWorkloadActions.js';
import { WorkloadActionServer } from '../workload/WorkloadActionServer.js';

const run = promisify(execFile);
const image = process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
const fixture = process.env.GAIA_LOCAL_GIT_FIXTURE === '1';
const url = 'https://github.com/owner/private.git';
const policy = {
  author: { name: 'GAIA', email: 'app@example.test' }, committer: { name: 'GAIA', email: 'app@example.test' },
  coAuthor: { name: 'Owner', email: 'owner@example.test' }, provenance: { runId: 'parent' },
};

test('Local Docker fetch and push preserve unreferenced advertised branch objects', {
  skip: !image && !fixture, timeout: 60_000,
}, async t => {
  if (!fixture) {
    await run('docker', ['run', '--rm', '--network', 'none', '-e', 'GAIA_LOCAL_GIT_FIXTURE=1', image!,
      'node', '--test', '/app/apps/workspace-executor/dist/isolated/local/LocalGitWorkflow.test.js'], { timeout: 55_000 });
    return;
  }
  const root = await mkdtemp(join(tmpdir(), 'gaia-local-git-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const repo = join(root, 'repo'), remote = join(root, 'remote.git'), source = join(root, 'source');
  const git = async (cwd: string, ...args: string[]) => (await run('/usr/bin/git',
    ['-c', 'user.name=GAIA', '-c', 'user.email=app@example.test', ...args],
    { cwd, env: managedGitEnvironment(undefined) })).stdout.trim();
  await git(root, 'init', '--bare', '--initial-branch=main', remote);

  // Intercept only authenticated HTTPS commands before spawn. The fixture container has no network.
  const spawn = childProcess.execFile;
  const commands: string[] = [];
  t.mock.method(childProcess, 'execFile', (binary: string, args: string[], options: ExecFileOptionsWithStringEncoding,
    callback: Parameters<typeof execFile>[3]) => {
    if (!options.env?.GAIA_MANAGED_GIT_AUTH_HEADER) return spawn(binary, args, options, callback);
    const command = args.findIndex(arg => ['ls-remote', 'fetch', 'push'].includes(arg));
    const gitDirectory = args.find(arg => arg.startsWith('--git-dir='));
    assert(gitDirectory && command > 0 && args.includes(url));
    assert(!gitDirectory.includes(repo));
    commands.push(args[command]!);
    return spawn(binary, [gitDirectory, ...args.slice(command).map(arg => arg === url ? remote : arg)],
      { ...options, env: managedGitEnvironment(undefined) }, callback);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const binding = { workspaceId: 'local-test', generation: 1 }, socket = join(root, 'actions.sock');
  const server = new WorkloadActionServer(socket, binding, root, createWorkloadActions('local-docker'));
  await server.start();
  const client = new WorkloadActionClient(socket, binding);
  t.after(async () => { client.close(); await server.stop(); });
  await client.handleMessage({ id: 'empty-clone', action: ISOLATED_CLONE,
    payload: { intent: { repoUrl: url }, oid: 'empty', checkout: 'main', contents: null } }, {
    env: { rootDir: root }, sendResp: response => assert.equal(response.success, true),
  });
  assert.equal(await git(repo, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
  assert.equal(await git(repo, 'config', 'branch.main.remote'), 'origin');
  assert.equal(await git(repo, 'config', 'branch.main.merge'), 'refs/heads/main');
  await git(repo, 'remote', 'rename', 'origin', 'push');
  const phases: string[] = [], requests: unknown[] = [];
  const transport = new ManagedGitRemoteTransport(client, {
    async handleMessage(request, context, before) {
      assert(!JSON.stringify(request).includes('fixture-token'));
      if (request.action === GIT_REMOTE_PREPARE) requests.push(request.payload);
      return client.handleMessage(request, context, before);
    },
  }, 1, () => () => {}, undefined, async ({ runId, commandId, action }, phase) => {
    phases.push(phase);
    return { runId, commandId, action, phase, parentRunId: 'parent', generation: 1, requestHash: 'a'.repeat(64),
      repoUrl: url, expiresAt: '2099-01-01T00:00:00Z', ...(phase !== 'deliver' && { token: 'fixture-token' }) };
  }, async () => policy, true);
  const invoke = async (action: RemoteGitAction, branch?: string) => {
    const responses: ActionResponse[] = [];
    requests.length = 0;
    phases.length = 0;
    await transport.handleMessage({ id: 'b'.repeat(64), action, payload: { repoUrl: url, ...(branch && { branch }) } }, {
      env: { rootDir: root, runId: 'local-test', runToken: 'fixture-token', backendHttpUrl: 'https://example.invalid' },
      sendResp: response => responses.push(response),
    });
    assert.equal(responses.length, 1);
    return responses[0]!;
  };
  const fetched = async () => {
    const response = await invoke('git_fetch');
    assert.equal(response.success, true, JSON.stringify(response));
    assert.deepEqual(phases, ['read', 'read', 'deliver']);
    return JSON.parse((response.payload as { stdout: string }).stdout);
  };
  assert.deepEqual(await fetched(), { fetchedHeads: 0 });
  assert.equal((await invoke('git_fetch', 'main')).success, false);
  await git(repo, 'commit', '--allow-empty', '-m', 'base');
  const main = await git(repo, 'rev-parse', 'HEAD');
  await git(repo, 'push', remote, 'main');
  await git(root, 'clone', remote, source);
  await git(source, 'switch', '-c', 'human-feature');
  await git(source, 'commit', '--allow-empty', '-m', 'unrelated human advancement');
  await git(source, 'push', remote, 'human-feature');
  const other = await git(source, 'rev-parse', 'HEAD');
  // A branch checkout and a detached tag checkout must both retain the real remote default.
  await git(source, 'tag', 'release-1');
  await git(source, 'push', remote, 'refs/tags/release-1');
  for (const branch of ['human-feature', 'release-1']) {
    const delivery = new LocalGitDelivery();
    const directory = 'clones/' + branch;
    try {
      const payload = await bundleLocalClone({ repoUrl: url, directory, branch }, remote,
        join(root, branch + '.bundle'), delivery, new AbortController().signal);
      await delivery.publish(() => {});
      await client.handleMessage({ id: 'checkout-' + branch, action: ISOLATED_CLONE, payload }, {
        env: { rootDir: root }, sendResp: response => assert.equal(response.success, true),
      });
      const clone = join(root, directory);
      assert.equal(await git(clone, 'rev-parse', 'HEAD'), other);
      assert.equal(await git(clone, 'symbolic-ref', 'refs/remotes/origin/HEAD'), 'refs/remotes/origin/main');
      assert.equal((await stat(clone)).mode & 0o005, 0o005);
    } finally { await delivery.dispose(); }
  }
  await git(source, 'push', remote, ':refs/tags/release-1');
  await git(repo, 'switch', '-c', 'gaia-run');
  await git(repo, 'tag', 'gaia-run');
  await git(repo, 'commit', '--allow-empty', '-m', 'change\n\nCo-authored-by: Owner <owner@example.test>\nGAIA-Run-Id: parent');
  const commit = await git(repo, 'rev-parse', 'HEAD');
  await writeFile(join(repo, 'staged'), 'keep');
  await git(repo, 'add', 'staged');
  await writeFile(join(repo, 'staged'), 'also keep');
  await writeFile(join(repo, '.git', 'FETCH_HEAD'), 'keep prior fetch state');
  const unavailable = await invoke('git_push');
  assert.equal(unavailable.success, false);
  assert.match(unavailable.error ?? '', /workspace_git_fetch/);
  assert(!phases.includes('write'));
  assert.deepEqual(await fetched(), { fetchedHeads: 2, updatedRef: 'refs/remotes/push/main', objectId: main });
  assert.equal(await git(repo, 'cat-file', '-t', other), 'commit');
  assert.equal(await git(repo, 'for-each-ref', '--contains', other), '');
  const refs = await git(repo, 'show-ref');
  const result = await invoke('git_push');
  assert.equal(result.success, true, JSON.stringify(result));
  assert.deepEqual(phases, ['read', 'read', 'deliver', 'write']);
  assert.deepEqual(requests, [{ action: 'git_push', intent: { repoUrl: url } },
    { action: 'git_push', intent: { repoUrl: url }, baselines: [other] }]);
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/gaia-run'), commit);
  assert.equal(await git(remote, 'tag'), '');
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/human-feature'), other);
  assert.equal(await git(repo, 'show-ref'), refs);
  assert.equal(await git(repo, 'status', '--porcelain'), 'AM staged');
  assert.equal(await readFile(join(repo, '.git', 'FETCH_HEAD'), 'utf8'), 'keep prior fetch state');
  assert.equal(commands.filter(command => command === 'push').length, 1);
});
