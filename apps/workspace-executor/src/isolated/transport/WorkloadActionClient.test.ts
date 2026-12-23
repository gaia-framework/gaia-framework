import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, createServer } from 'node:net';
import { once } from 'node:events';
import type { ActionEnvironment, ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';
import { WorkloadActionClient } from './WorkloadActionClient.js';
import { WorkloadActionServer } from '../workload/WorkloadActionServer.js';
import { createWorkloadActions } from '../workload/createWorkloadActions.js';
import { actionDigest, encodeFrame, ActionFrameDecoder, MAX_ACTION_FRAME_BYTES } from '../protocol/ActionFrames.js';
import { boundShellResult, shellOutputLimit } from '../protocol/ShellOutputLimit.js';
import { ManagedGitCommitTransport } from '../supervisor/git/ManagedGitCommitTransport.js';
import { ISOLATED_GIT_COMMIT_ACTION, ISOLATED_GIT_COMMIT_UNKNOWN } from '../protocol/ManagedGitCommit.js';
import { WorkspaceCommandDispatcher } from '../../runtime/WorkspaceCommandDispatcher.js';
import { CommandJournal } from '../../runtime/CommandJournal.js';

const binding = { workspaceId: 'isolated-workspace', generation: 1 };
const linux = { skip: process.platform !== 'linux' };
async function fixture(maximumOutputBytes?: number, localDocker = false) {
  const root = await mkdtemp(join(tmpdir(), 'gaia-isolated-action-')), socket = join(root, 'action.sock');
  const core = createWorkloadActions(localDocker ? 'local-docker' : false);
  const server = new WorkloadActionServer(socket, binding, root, core, false, maximumOutputBytes, localDocker);
  await server.start();
  const client = new WorkloadActionClient(socket, binding, maximumOutputBytes, localDocker);
  const env: ActionEnvironment = { rootDir: root, runToken: 'SUPERVISOR_SECRET', backendHttpUrl: 'https://control.private', shell: { timeoutMs: null } };
  const invoke = async (request: ActionRequest, environment = env) => {
    let result: ActionResponse | undefined;
    await client.handleMessage(request, { env: environment, sendResp: value => { result = value; } });
    assert(result);
    return result;
  };

  return {
    root, socket, core, server, client, env, invoke, async close() {
      await server.stop();
      await rm(root, { recursive: true, force: true });
    }
  };
}

test('uses actual Unix action transport for files, working directory and shell without forwarding supervisor authority', linux, async () => {
  const f = await fixture();
  try {
    f.core.registerAction('inspect_environment', async (_payload, context) => {
      assert.equal(context.env.runToken, undefined);
      assert.equal(context.env.backendHttpUrl, undefined);
      assert.equal(context.env.shell?.timeoutMs, null);
      context.sendResp({ id: context.messageId, action: context.action, success: true });
    });
    assert((await f.invoke({ id: 'inspect', action: 'inspect_environment' })).success);
    assert((await f.invoke({ id: 'write', action: 'write_file', payload: { path: 'original.txt', content: 'original bytes' } })).success);
    assert.equal(await readFile(join(f.root, 'original.txt'), 'utf8'), 'original bytes');
    const exec = await f.invoke({ id: 'shell', action: 'exec', payload: { command: 'mkdir child; printf shell-result' } });
    assert(exec.success);
    const cd = await f.invoke({ id: 'cd', action: 'cd', payload: { path: 'child' } });
    assert(cd.success);
    assert.equal(f.env.workingDirectory, join(f.root, 'child'));
    assert.equal((await f.invoke({ id: 'blocked', action: 'publish_artifacts', payload: {} })).success, false);
  } finally { await f.close(); }
});

test('Local Docker recovers a renamed current directory without closing the runner or changing it implicitly', linux, async t => {
  const f = await fixture(undefined, true);
  t.after(() => f.close());
  const original = join(f.root, 'original'), moved = join(f.root, 'moved');
  await mkdir(original);
  await writeFile(join(original, 'test.txt'), 'contents');
  const journal = new CommandJournal(join(f.root, 'commands'));
  const dispatcher = new WorkspaceCommandDispatcher(f.client, f.env, journal);
  assert((await dispatcher.execute({ id: 'enter', action: 'cd', payload: { dirPath: original } })).success);
  assert((await dispatcher.execute({ id: 'rename', action: 'move_file', payload: { sourcePath: original, destinationPath: moved } })).success);
  const relative = await dispatcher.execute({ id: 'relative', action: 'read_file', payload: { filePath: 'test.txt' } });
  assert.equal(relative.success, false);
  assert.match(relative.error ?? '', /absolute workspace path/);
  assert.equal((await journal.inspect('relative')).status, 'completed');
  const absolute = await dispatcher.execute({ id: 'absolute', action: 'read_file', payload: { path: join(moved, 'test.txt') } });
  assert.deepEqual(absolute.payload, { content: 'contents' });
  assert.equal((await dispatcher.execute({ id: 'escape', action: 'cd', payload: { path: '/' } })).success, false);
  assert.equal(await journal.loadWorkingDirectory(), original);
  assert((await dispatcher.execute({ id: 'reset', action: 'cd', payload: { path: f.root } })).success);
  assert.equal(await journal.loadWorkingDirectory(), f.root);
  const pwd = await dispatcher.execute({ id: 'pwd', action: 'exec', payload: { command: 'pwd' } });
  assert.equal((pwd.payload as { stdout: string }).stdout.trim(), f.root);
});

test('Local Docker returns correlated size failures for file requests and read-only results', linux, async t => {
  const f = await fixture(undefined, true);
  t.after(() => f.close());
  const journal = new CommandJournal(join(f.root, 'commands'));
  const dispatcher = new WorkspaceCommandDispatcher(f.client, f.env, journal);
  const content = 'a'.repeat(MAX_ACTION_FRAME_BYTES);
  const write = await dispatcher.execute({ id: 'big-write', action: 'write_file', payload: { filePath: 'missing', content } });
  assert.equal(write.success, false);
  assert.match(write.error ?? '', /request exceeds/);
  assert.equal((await journal.inspect(write.id)).status, 'completed');
  await assert.rejects(readFile(join(f.root, 'missing')), { code: 'ENOENT' });
  await writeFile(join(f.root, 'large.txt'), content);
  for (const action of ['read_file', 'tree', 'list_files']) {
    if (action !== 'read_file') f.core.registerAction(action, async (_payload, context) => {
      context.sendResp({ id: context.messageId, action, success: true, payload: { content } });
    });
    const result = await dispatcher.execute({ id: action, action, payload: { path: 'large.txt' } });
    assert.equal(result.id, action);
    assert.equal(result.action, action);
    assert.equal(result.success, false);
    assert.match(result.error ?? '', /result exceeds/);
    assert.deepEqual((await journal.inspect(result.id)).response, result);
  }
  assert((await f.invoke({ id: 'still-connected', action: 'get_operating_system' })).success);
});

test('Machine workloads retain their existing missing-directory and oversized request handling', linux, async t => {
  const f = await fixture();
  t.after(() => f.close());
  await mkdir(join(f.root, 'original'));
  assert((await f.invoke({ id: 'enter', action: 'cd', payload: { path: 'original' } })).success);
  await rename(join(f.root, 'original'), join(f.root, 'moved'));
  await assert.rejects(f.invoke({ id: 'reset', action: 'cd', payload: { path: f.root } }), /unknown/);
  await assert.rejects(f.invoke({ id: 'big-write', action: 'write_file', payload: {
    path: 'missing', content: 'a'.repeat(MAX_ACTION_FRAME_BYTES)
  } }), /Invalid isolated action frame/);
});

test('returns complete UTF-8 prefixes across the workload socket while bounding raw shell output', linux, async () => {
  const f = await fixture(4);
  const chunks: Buffer[] = [];
  try {
    const response = await f.invoke({
      id: 'utf8-prefix', action: 'exec', payload: { command: "printf 'a🍎b'; printf '🍎' >&2" },
    }, {
      ...f.env,
      onShellOutput: (stream, chunk) => { if (stream === 'stdout') chunks.push(Buffer.from(chunk)); },
    });

    assert.equal(response.success, true);
    assert.deepEqual(Buffer.concat(chunks), Buffer.from('a🍎b').subarray(0, 4));
    const { stdout, stderr, stdoutTruncated, stderrTruncated } = response.payload as Record<string, unknown>;
    assert.deepEqual({ stdout, stderr, stdoutTruncated, stderrTruncated },
      { stdout: 'a', stderr: '🍎', stdoutTruncated: true, stderrTruncated: false });
  } finally {
    await f.close();
  }
});

test('enforces the operator output budget for the shell, the terminal result and both output streams', linux, async () => {
  const f = await fixture(4);
  const seen = { stdout: '', stderr: '' };
  try {
    const result = await f.invoke({
      id: 'bounded', action: 'exec',
      payload: { command: 'printf 123456789; printf abcdefghi >&2' }
    }, {
      ...f.env, onShellOutput: (stream, chunk) => { seen[stream] += Buffer.from(chunk).toString(); },
    });
    assert.equal(result.success, true);
    assert.deepEqual(seen, { stdout: '1234', stderr: 'abcd' });
    assert(result.payload && typeof result.payload === 'object');
    const { stdout, stderr, stdoutTruncated, stderrTruncated } = result.payload as Record<string, unknown>;
    assert.deepEqual({ stdout, stderr, stdoutTruncated, stderrTruncated },
      { stdout: '1234', stderr: 'abcd', stdoutTruncated: true, stderrTruncated: true });
  } finally { await f.close(); }
});

test('requires a valid shell output limit and bounds the final UTF-8 text independently', () => {
  for (const value of ['0', '-1', '1048577', '1e2', '']) assert.throws(() => shellOutputLimit(value));
  assert.equal(shellOutputLimit('4'), 4);
  const result = { stdout: 'a🍎b', stderr: 'okay', stdoutTruncated: false, stderrTruncated: false };
  boundShellResult(result, 4);
  assert.deepEqual(result, { stdout: 'a', stderr: 'okay', stdoutTruncated: true, stderrTruncated: false });
});

test('a supervisor with a stricter budget stops forwarding excess output and does not retry', linux, async () => {
  const f = await fixture(8);
  const strict = new WorkloadActionClient(f.socket, binding, 4);
  const forwarded: Buffer[] = [];
  try {
    await assert.rejects(strict.handleMessage({
      id: 'mismatched-limits', action: 'exec', payload: { command: 'printf x >> once; printf abcdefgh' },
    }, {
      env: { ...f.env, onShellOutput: (_stream, chunk) => { forwarded.push(Buffer.from(chunk)); } },
      sendResp: () => assert.fail('An over-budget stream cannot supply a successful result'),
    }), /unknown/);
    assert.equal(Buffer.concat(forwarded).length, 0);
    assert.equal(await readFile(join(f.root, 'once'), 'utf8'), 'x');
  } finally {
    strict.close();
    await f.close();
  }
});

test('rejects stale generations and cancellation before dispatch, and aborts a live action on cancellation', linux, async () => {
  const f = await fixture();
  try {
    const stale = new WorkloadActionClient(f.socket, { ...binding, generation: 2 });
    await assert.rejects(stale.handleMessage({ id: 'stale', action: 'exec', payload: { command: 'touch forbidden' } }, { env: f.env, sendResp: () => assert.fail('Stale response') }), /unknown/);
    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(f.invoke({ id: 'cancel-before', action: 'exec', payload: { command: 'touch forbidden' } }, { ...f.env, abortSignal: cancelled.signal }), /before dispatch/);
    await assert.rejects(readFile(join(f.root, 'forbidden')), { code: 'ENOENT' });
    const controller = new AbortController();
    let entered = false, terminated = false;
    f.core.registerAction('wait_for_cancel', async (_payload, context) => {
      entered = true;
      await once(context.env.abortSignal!, 'abort');
      terminated = true;
      context.sendResp({ id: context.messageId, action: context.action, success: false, error: 'cancelled' });
    });
    const result = f.invoke({ id: 'cancel-active', action: 'wait_for_cancel' }, { ...f.env, abortSignal: controller.signal });
    while (!entered) await new Promise(resolve => setTimeout(resolve, 5));
    controller.abort();
    assert.equal((await result).success, false);
    assert(terminated);
  } finally { await f.close(); }
});

test('treats workload loss and forged response identity as unknown, never successful completion', linux, async () => {
  for (const forged of [false, true]) {
    const root = await mkdtemp(join(tmpdir(), 'gaia-untrusted-socket-')), socket = join(root, 'action.sock');
    const server = createServer(peer => peer.once('data', () => {
      if (forged) peer.end(encodeFrame({ version: 1, kind: 'result', response: { id: 'other-command', action: 'exec', success: true }, workingDirectory: '.' }));
      else peer.destroy();
    }));
    server.listen(socket);
    await once(server, 'listening');
    try { await assert.rejects(new WorkloadActionClient(socket, binding).handleMessage({ id: 'original', action: 'exec' }, { env: { rootDir: root }, sendResp: () => assert.fail('Forged completion') }), /unknown/); }
    finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  }
});

test('cancellation received before the workload handler starts prevents file effects', linux, async () => {
  const f = await fixture();
  try {
    const request = {
      version: 1 as const, kind: 'execute' as const, binding,
      request: { id: 'cancel-before-handler', action: 'write_file', payload: { path: 'forbidden', content: 'not allowed' } },
      workingDirectory: '.', unlimitedCommand: false
    };
    const socket = connect(f.socket);
    await once(socket, 'connect');
    const chunks: Buffer[] = [];
    socket.on('data', chunk => chunks.push(chunk));
    socket.write(Buffer.concat([encodeFrame({ ...request, digest: actionDigest(request) }), encodeFrame({ version: 1, kind: 'cancel', id: request.request.id })]));
    await once(socket, 'close');
    const response = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(response.response.success, false);
    assert.equal(response.response.payload.cancelled, true);
    await assert.rejects(readFile(join(f.root, 'forbidden')), { code: 'ENOENT' });
  } finally { await f.close(); }
});

test('an uncertain managed commit traverses the actual socket rejection and remains a non-replayable started journal claim', linux, async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-isolated-commit-unknown-')), socketPath = join(root, 'action.sock');
  let deliveries = 0, policies = 0;
  const server = createServer(socket => {
    const decoder = new ActionFrameDecoder();
    socket.on('data', bytes => decoder.push(bytes, () => {
      deliveries++;
      socket.end(encodeFrame({
        version: 1, kind: 'result', response: {
          id: 'local-commit', action: ISOLATED_GIT_COMMIT_ACTION,
          success: false, error: ISOLATED_GIT_COMMIT_UNKNOWN
        }, workingDirectory: '.'
      }));
    }));
  });
  server.listen(socketPath);
  await once(server, 'listening');
  const client = new WorkloadActionClient(socketPath, binding), journal = new CommandJournal(join(root, 'commands'));
  const policy = {
    author: { name: 'GAIA', email: 'gaia@example.test' }, committer: { name: 'GAIA', email: 'gaia@example.test' },
    coAuthor: { name: 'Owner', email: 'owner@example.test' }, provenance: { runId: 'parent-run' }
  };
  const transport = new ManagedGitCommitTransport(client, async () => {
    policies++;
    return policy;
  });
  const dispatcher = new WorkspaceCommandDispatcher(transport, {
    rootDir: root, runId: binding.workspaceId,
    runToken: 'SYNTHETIC_SUPERVISOR_ONLY', backendHttpUrl: 'https://backend.example.test'
  }, journal);
  const request = { id: 'local-commit', action: 'git_commit', payload: { repoUrl: 'https://github.com/owner/project.git', message: 'Local commit' } };
  try {
    await assert.rejects(dispatcher.execute(request), /unknown/);
    assert.equal((await journal.inspect(request.id)).status, 'outcome_unknown');
    assert.equal((await dispatcher.execute(request)).error, 'command_outcome_unknown');
    assert.equal(deliveries, 1);
    assert.equal(policies, 1);
    assert.equal((await journal.inspect(request.id)).status, 'outcome_unknown');
  } finally {
    client.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
