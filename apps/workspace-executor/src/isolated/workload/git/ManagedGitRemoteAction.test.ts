import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ActionResponse } from '@gaia-framework/action-executor-core';
import { managedGitRemoteActions } from './ManagedGitRemoteAction.js';
import { withIsolatedRemoteRepository } from '../../supervisor/git/ManagedGitRemoteTransport.js';
import { gitBundle, GIT_FETCH_APPLY, GIT_REMOTE_PREPARE, remotePreparation } from '../../protocol/ManagedGitRemote.js';
import { managedGitEnvironment } from '../../../utils/ManagedGitCommand.js';

const run = promisify(execFile);
async function fixture(perform: (root: string, git: (args: string[], cwd?: string) => Promise<string>) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'gaia-isolated-remote-test-'));
  const repo = path.join(root, 'repo');
  await mkdir(repo);
  const git = async (args: string[], cwd = repo) => (await run('/usr/bin/git', args, { cwd, env: managedGitEnvironment(undefined), encoding: 'utf8' })).stdout;
  try {
    await git(['init', '--initial-branch=main', '.']);
    await writeFile(path.join(repo, 'tracked.txt'), 'original\n');
    await git(['add', 'tracked.txt']);
    await git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'original']);
    await git(['remote', 'add', 'origin', 'https://github.com/owner/private.git']);
    await perform(root, git);
  } finally { await rm(root, { recursive: true, force: true }); }
}
test('credential-free fetch imports real bundle and CASes tracking ref while preserving worktree and HEAD', { skip: process.platform !== 'linux' }, async () => {
  await fixture(async (root, git) => {
    const source = path.join(root, 'remote');
    await git(['clone', '--no-local', path.join(root, 'repo'), source]);
    await writeFile(path.join(source, 'remote.txt'), 'remote only\n');
    await git(['add', 'remote.txt'], source);
    await git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'remote'], source);
    const oid = (await git(['rev-parse', 'HEAD'], source)).trim(), file = path.join(root, 'remote.bundle');
    await git(['bundle', 'create', file, 'refs/heads/main'], source);
    const beforeHead = (await git(['rev-parse', 'HEAD'])).trim();
    await writeFile(path.join(root, 'repo', 'untracked.txt'), 'keep\n');
    const actions = managedGitRemoteActions(), responses: ActionResponse[] = [];
    const context = { env: { rootDir: root }, messageId: 'original-fetch', action: GIT_REMOTE_PREPARE, sendResp: (response: ActionResponse) => responses.push(response) };
    await actions.prepare({ action: 'git_fetch', intent: { repoUrl: 'https://github.com/owner/private', cwd: 'repo', branch: 'main' } }, context);
    const preparation = remotePreparation(responses[0]!.payload);
    responses.length = 0;
    await actions.apply({ preparation, branch: 'main', oid, contents: gitBundle(await readFile(file)) }, { ...context, action: GIT_FETCH_APPLY });
    assert.equal(responses[0]?.success, true);
    assert.equal((await git(['rev-parse', 'refs/remotes/origin/main'])).trim(), oid);
    assert.equal((await git(['rev-parse', 'HEAD'])).trim(), beforeHead);
    assert.equal(await readFile(path.join(root, 'repo', 'untracked.txt'), 'utf8'), 'keep\n');
    assert.equal((await git(['status', '--porcelain'])).trim(), '?? untracked.txt');
  });
});
test('changed original tracking ref refuses fetch delivery before user repository mutation', { skip: process.platform !== 'linux' }, async () => {
  await fixture(async (root, git) => {
    const file = path.join(root, 'same.bundle'), oid = (await git(['rev-parse', 'HEAD'])).trim();
    await git(['bundle', 'create', file, 'refs/heads/main']);
    const actions = managedGitRemoteActions(), responses: ActionResponse[] = [];
    const context = { env: { rootDir: root }, messageId: 'original', action: GIT_REMOTE_PREPARE, sendResp: (response: ActionResponse) => responses.push(response) };
    await actions.prepare({ action: 'git_fetch', intent: { repoUrl: 'https://github.com/owner/private', cwd: 'repo', branch: 'main' } }, context);
    const preparation = remotePreparation(responses[0]!.payload);
    await git(['update-ref', 'refs/remotes/origin/main', oid]);
    responses.length = 0;
    await actions.apply({ preparation, branch: 'main', oid, contents: gitBundle(await readFile(file)) }, { ...context, action: GIT_FETCH_APPLY });
    assert.equal(responses[0]?.success, false);
    assert.match(responses[0]?.error ?? '', /before mutation/);
  });
});
test('push snapshot crosses as bounded Git objects, never workload configuration or helper programs', { skip: process.platform !== 'linux' }, async () => {
  await fixture(async (root, git) => {
    const marker = path.join(root, 'hook-ran');
    await git(['config', 'credential.helper', '!touch ' + marker]);
    await git(['config', 'core.hooksPath', root]);
    await writeFile(path.join(root, 'reference-transaction'), '#!/bin/sh\ntouch ' + marker + '\n', { mode: 0o700 });
    const actions = managedGitRemoteActions(), responses: ActionResponse[] = [];
    await actions.prepare({ action: 'git_push', intent: { repoUrl: 'https://github.com/owner/private', cwd: 'repo', branch: 'main' } },
      { env: { rootDir: root }, messageId: 'push-original', action: GIT_REMOTE_PREPARE, sendResp: response => responses.push(response) });
    const preparation = remotePreparation(responses[0]!.payload);
    await withIsolatedRemoteRepository(preparation, new AbortController().signal, async (cwd) => {
      const config = await readFile(path.join(cwd, '.git', 'config'), 'utf8');
      assert.equal(config.includes(marker), false);
      assert.equal(config.includes('credential'), false);
      assert.equal(config.includes('hooksPath'), false);
      assert.equal((await git(['rev-parse', 'refs/heads/main'], cwd)).trim(), preparation.oid);
      await assert.rejects(readFile(path.join(cwd, '.git', 'hooks', 'reference-transaction')), { code: 'ENOENT' });
    });
    await assert.rejects(readFile(marker), { code: 'ENOENT' });
    assert.equal(JSON.stringify(preparation).includes('credential.helper'), false);
  });
});
