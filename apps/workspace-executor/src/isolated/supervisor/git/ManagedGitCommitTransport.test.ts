import assert from 'node:assert/strict';
import { ManagedGitCloneTransport } from './ManagedGitCloneTransport.js';
import { cloneBytes } from '../../protocol/ManagedGitClone.js';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isolatedGitCloneAction } from '../../workload/git/ManagedGitCloneAction.js';
import test from 'node:test';
import type { ActionEnvironment, ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';
import { ManagedGitCommitTransport } from './ManagedGitCommitTransport.js';
import { ISOLATED_GIT_COMMIT_ACTION, ISOLATED_GIT_COMMIT_UNKNOWN, copyAuthorizedLocalCommit } from '../../protocol/ManagedGitCommit.js';
import { resolveGithubCommitPolicy } from '../../../utils/index.js';

const intent = { repoUrl: 'https://github.com/owner/project.git', cwd: 'repo', message: 'Local change' };
const policy = {
  author: { name: 'GAIA', email: 'gaia@example.test' }, committer: { name: 'GAIA bot', email: 'bot@example.test' },
  coAuthor: { name: 'Owner', email: 'owner@example.test' }, provenance: { runId: 'parent-run', runUrl: 'https://chat.example.test/runs/parent-run' }
};
const env: ActionEnvironment = { rootDir: '/workspace', runId: 'workspace-id', runToken: 'SYNTHETIC_RUN_SECRET', backendHttpUrl: 'https://control.example.test/api/v1' };
const result = { stdout: '[main abc123] Local change', stderr: '', exitCode: 0, success: true };

test('imports one real offline branch and refuses an existing destination', { skip: process.platform !== 'linux' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gaia-clone-import-')), run = promisify(execFile);
  try {
    const src = join(dir, 'source'), dest = join(dir, 'workspace'), bundle = join(dir, 'input.bundle');
    await mkdir(src);
    await mkdir(dest);
    const git = (args: string[], cwd = src) => run('/usr/bin/git', args, { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
    await git(['init', '-b', 'main']);
    await writeFile(join(src, 'hello.txt'), 'private clone\n');
    await git(['add', 'hello.txt']);
    await git(['-c', 'user.name=Fixture', '-c', 'user.email=test@localhost', 'commit', '-m', 'original']);
    const oid = (await git(['rev-parse', 'HEAD'])).stdout.trim();
    await git(['bundle', 'create', bundle, 'refs/heads/main']);
    const data = await readFile(bundle), input = {
      intent: { repoUrl: 'https://github.com/owner/private', directory: 'approved' }, branch: 'main', oid,
      bytes: data.length, bundle: data.toString('base64'), sha256: createHash('sha256').update(data).digest('hex')
    };
    const context = { env: { rootDir: dest }, messageId: 'original', action: 'managed_git_clone', sendResp: (r: ActionResponse) => assert.equal(r.success, true) };
    await isolatedGitCloneAction(input, context);
    assert.equal(await readFile(join(dest, 'approved', 'hello.txt'), 'utf8'), 'private clone\n');
    assert.equal((await git(['rev-parse', 'HEAD'], join(dest, 'approved'))).stdout.trim(), oid);
    assert.equal((await git(['remote', 'get-url', 'origin'], join(dest, 'approved'))).stdout.trim(), 'https://github.com/owner/private.git');
    await assert.rejects(async () => { await isolatedGitCloneAction(input, context); }, /EEXIST/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('only the original active clone can disclose private contents after a second live authorization', async () => {
  for (const mode of ['allowed', 'revoked', 'disconnected', 'cancelled', 'stale-generation']) {
    const originalFetch = globalThis.fetch, controller = new AbortController();
    let delivered = false, active = true, response: ActionResponse | undefined;
    const commandId = 'c'.repeat(64), intent = { repoUrl: 'https://github.com/owner/private', directory: 'approved' };
    const data = Buffer.from('bounded contents');
    try {
      globalThis.fetch = async (_url, options) => {
        const input = JSON.parse(String(options!.body));
        assert.equal(input.commandId, commandId);
        assert.equal(input.intent.repoUrl, intent.repoUrl);
        if (input.phase === 'deliver' && mode === 'revoked') return new Response('', { status: 403 });
        const acquire = input.phase === 'acquire';
        if (!acquire && mode === 'disconnected') active = false;
        if (!acquire && mode === 'cancelled') controller.abort();
        return Response.json({
          repoUrl: intent.repoUrl + '.git', runId: env.runId, parentRunId: 'parent', generation: !acquire && mode === 'stale-generation' ? 3 : 2,
          commandId, requestHash: 'a'.repeat(64), expiresAt: new Date(Date.now() + 30000).toISOString(), ...(acquire ? { token: 'TEST_GITHUB_SECRET' } : {})
        });
      };
      const transport = new ManagedGitCloneTransport({ handleMessage: async () => assert.fail('Wrong channel') }, {
        handleMessage: async (request, context, authorize) => {
          const check = await authorize!();
          check();
          assert.ok(!JSON.stringify(request).includes('TEST_GITHUB_SECRET'));
          assert.ok(!JSON.stringify(request).includes(env.runToken!));
          assert.equal(cloneBytes(request.payload).data.toString(), 'bounded contents');
          delivered = true;
          context.sendResp({ id: request.id, action: request.action, success: true });
        }
      }, 2, () => () => { if (!active) throw new Error('socket closed'); }, async (intent, permit) => {
        assert.equal(permit.token, 'TEST_GITHUB_SECRET');
        return { intent, branch: 'main', oid: '1'.repeat(40), bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), bundle: data.toString('base64') };
      });
      await transport.handleMessage({ id: commandId, action: 'git_clone', payload: intent }, { env: { ...env, abortSignal: controller.signal }, sendResp: value => { response = value; } });
      assert.equal(delivered, mode === 'allowed');
      assert.equal(response?.success, mode === 'allowed');
    } finally { globalThis.fetch = originalFetch; }
  }
});

test('resolves the complete policy with current supervisor authority and forwards only bounded public metadata', async () => {
  const original = globalThis.fetch, requests: ActionRequest[] = [], replies: ActionResponse[] = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://control.example.test/api/v1/workspaces/github/commit-policy');
    assert.equal(init?.redirect, 'error');
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer SYNTHETIC_RUN_SECRET');
    assert.deepEqual(JSON.parse(String(init?.body)), { repoUrl: intent.repoUrl, runId: 'workspace-id' });
    return new Response(JSON.stringify(policy));
  };
  try {
    const transport = new ManagedGitCommitTransport({
      async handleMessage(request, context) {
        requests.push(request);
        const body = copyAuthorizedLocalCommit(request.payload);
        assert.deepEqual(body.policy, policy);
        assert.deepEqual(body.request, intent);
        assert.doesNotMatch(JSON.stringify(request), /SYNTHETIC_RUN_SECRET|control\.example|runToken|Authorization/);
        context.sendResp({ id: request.id, action: request.action, success: true, payload: result });
      }
    });
    await transport.handleMessage({ id: 'commit-1', action: 'git_commit', payload: intent }, { env, sendResp: response => replies.push(response) });
    assert.equal(requests[0]?.action, ISOLATED_GIT_COMMIT_ACTION);
    assert.deepEqual(replies, [{ id: 'commit-1', action: 'git_commit', success: true, payload: result }]);
  } finally { globalThis.fetch = original; }
});

test('reserves internal action and refuses caller policy, malformed intent and oversized message before backend or workload', async () => {
  let authority = 0, forwarded = 0;
  const transport = new ManagedGitCommitTransport({ async handleMessage() { forwarded++; } }, async () => {
    authority++;
    return policy;
  });
  for (const request of [
    { id: 'internal', action: ISOLATED_GIT_COMMIT_ACTION, payload: { version: 1, request: intent, policy } },
    { id: 'forged', action: 'git_commit', payload: { ...intent, policy } },
    { id: 'oversized', action: 'git_commit', payload: { ...intent, message: 'x'.repeat(8193) } },
    { id: 'provenance', action: 'git_commit', payload: { ...intent, message: 'Changed\n\nGAIA-Run-Id: forged' } },
    { id: 'repo', action: 'git_commit', payload: { ...intent, repoUrl: 'https://token@github.com/owner/project' } },
  ]) {
    let response: ActionResponse | undefined;
    await transport.handleMessage(request, { env, sendResp: value => { response = value; } });
    assert.equal(response?.success, false);
  }
  assert.equal(authority, 0);
  assert.equal(forwarded, 0);
});

test('refuses malformed/oversized policy, cancellation after authorization, and carried workload authority', async () => {
  const original = globalThis.fetch;
  try {
    for (const body of [{ ...policy, token: 'MUST_NOT_CROSS' }, { ...policy, author: { ...policy.author, name: 'x\nGAIA-Run-Id: injected' } },
    { ...policy, provenance: { ...policy.provenance, runUrl: 'https://secret@chat.example.test/run' } }, 'x'.repeat(16385)]) {
      globalThis.fetch = async () => new Response(typeof body === 'string' ? body : JSON.stringify(body));
      await assert.rejects(resolveGithubCommitPolicy(env.backendHttpUrl, env.runToken, env.runId, intent.repoUrl));
    }
  } finally { globalThis.fetch = original; }
  const cancelled = new AbortController();
  let forwarded = false;
  await new ManagedGitCommitTransport({ async handleMessage() { forwarded = true; } }, async (_url, _token, _id, _repo, signal) => {
    assert.equal(signal, cancelled.signal);
    cancelled.abort();
    return policy;
  }).handleMessage({ id: 'cancelled', action: 'git_commit', payload: intent }, { env: { ...env, abortSignal: cancelled.signal }, sendResp: response => assert.equal(response.success, false) });
  assert.equal(forwarded, false);
  for (const response of [
    { success: true, payload: { ...result, policy } },
    { success: true, payload: result, policy },
    { success: false, error: 'refused', payload: { policy } },
    { success: false, error: ISOLATED_GIT_COMMIT_UNKNOWN },
  ]) await assert.rejects(new ManagedGitCommitTransport({
    async handleMessage(request, context) {
      context.sendResp({ id: request.id, action: request.action, ...response });
    }
  }, async () => policy).handleMessage({ id: 'unknown', action: 'git_commit', payload: intent }, { env, sendResp: () => assert.fail('Untrusted completion') }), /unknown/);
});
