import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';
import { ManagedGitRemoteTransport, type IsolatedRemoteOperations } from './ManagedGitRemoteTransport.js';
import { gitBundle, GIT_FETCH_APPLY, GIT_REMOTE_PREPARE, remotePreparation, remoteGitIntent } from '../../protocol/ManagedGitRemote.js';
import type { WorkloadActionClient } from '../../transport/WorkloadActionClient.js';

const intent = { repoUrl: 'https://github.com/owner/private', cwd: 'repo', branch: 'main' };
const policy = {
  author: { name: 'GAIA', email: 'app@example.test' }, committer: { name: 'GAIA', email: 'app@example.test' },
  coAuthor: { name: 'Owner', email: 'owner@example.test' }, provenance: { runId: 'parent' }
};
const data = gitBundle(Buffer.from('synthetic bundle bytes'));

test('remote protocols preserve journal intent bytes and refuse credential-bearing or changed bundles', () => {
  assert.deepEqual(remoteGitIntent({ ...intent, repoUrl: 'https://github.com/Owner/Private' }), { ...intent, repoUrl: 'https://github.com/Owner/Private' });
  assert.throws(() => remoteGitIntent({ ...intent, token: 'secret' }));
  assert.throws(() => remotePreparation({ action: 'git_push', intent, remote: 'origin', repositorySha256: 'a'.repeat(64), tracking: {}, branch: 'main', oid: 'b'.repeat(40), contents: { ...data, bundle: 'invalid' } }));
});

for (const action of ['git_fetch', 'git_push'] as const) test(`${action} binds original command and keeps provider tokens out of workload IPC`, async () => {
  const phases: string[] = [], ipc: ActionRequest[] = [], responses: ActionResponse[] = [];
  const preparation = {
    action, intent, remote: 'origin', repositorySha256: 'a'.repeat(64), tracking: {},
    ...(action === 'git_push' ? { branch: 'main', oid: 'b'.repeat(40), contents: data } : {})
  };
  const workload: Pick<WorkloadActionClient, 'handleMessage'> = {
    handleMessage: async (request, context, before) => {
      ipc.push(request);
      if (before) {
        const check = await before();
        check();
      }
      context.sendResp({
        id: request.id, action: request.action, success: true, payload: request.action === GIT_REMOTE_PREPARE ? preparation :
          { stdout: 'fetched', stderr: '', exitCode: 0, success: true }
      });
    }
  };
  const operations: IsolatedRemoteOperations = {
    fetch: async (prepared, read) => {
      assert.equal((await read()).token, 'provider-read');
      return { preparation: prepared, branch: 'main', oid: 'b'.repeat(40), contents: data };
    }, push: async (_prepared, read, write, _policy, _signal, beforePush) => {
      assert.equal((await read()).token, 'provider-read');
      assert.equal((await write()).token, 'provider-write');
      beforePush();
      return { stdout: 'pushed', stderr: '', exitCode: 0 };
    }
  };
  const authorize: ConstructorParameters<typeof ManagedGitRemoteTransport>[5] = async ({ runId, commandId, action: selected }, phase) => {
    phases.push(phase);
    return {
      runId, commandId, action: selected, phase, parentRunId: 'parent', generation: 3, requestHash: 'd'.repeat(64),
      repoUrl: 'https://github.com/owner/private.git', expiresAt: '2099-01-01T00:00:00Z', ...(phase === 'deliver' ? {} : { token: 'provider-' + phase })
    };
  };
  const transport = new ManagedGitRemoteTransport({ handleMessage: async () => { throw new Error('Unexpected fallback'); } }, workload, 3, () => () => { }, operations, authorize, async () => policy);
  await transport.handleMessage({ id: 'c'.repeat(64), action, payload: intent }, { env: { rootDir: '/workspace', runId: 'workspace', runToken: 'RUN_PRIVATE', backendHttpUrl: 'https://control.example/api/v1' }, sendResp: response => responses.push(response) });
  assert.equal(responses.length, 1);
  assert.equal(responses[0]!.success, true);
  assert.deepEqual(phases, action === 'git_fetch' ? ['read', 'read', 'deliver'] : ['read', 'read', 'write']);
  assert.equal(JSON.stringify(ipc).includes('provider-'), false);
  assert.equal(JSON.stringify(ipc).includes('RUN_PRIVATE'), false);
});

test('revoked delivery is deterministic; lost delivery after entry remains unknown without replay', async () => {
  for (const mode of ['revoked', 'lost'] as const) {
    const responses: ActionResponse[] = [];
    let applies = 0;
    const workload: Pick<WorkloadActionClient, 'handleMessage'> = {
      handleMessage: async (request, context, before) => {
        if (request.action === GIT_REMOTE_PREPARE) {
          context.sendResp({
            id: request.id, action: request.action, success: true,
            payload: { action: 'git_fetch', intent, remote: 'origin', repositorySha256: 'a'.repeat(64), tracking: {} }
          });
          return;
        }
        if (before) {
          const check = await before();
          check();
        }
        applies++;
        throw new Error('Lost original result');
      }
    };
    const authorize: ConstructorParameters<typeof ManagedGitRemoteTransport>[5] = async ({ runId, commandId, action }, phase) => {
      if (phase === 'deliver' && mode === 'revoked') throw new Error('Revoked');
      return {
        runId, commandId, action, phase, parentRunId: 'parent', generation: 3, requestHash: 'd'.repeat(64), repoUrl: 'https://github.com/owner/private.git',
        expiresAt: '2099-01-01T00:00:00Z', ...(phase === 'deliver' ? {} : { token: 'provider-read' })
      };
    };
    const transport = new ManagedGitRemoteTransport({ handleMessage: async () => { } }, workload, 3, () => () => { },
      { fetch: async preparation => ({ preparation, branch: 'main', oid: 'b'.repeat(40), contents: data }), push: async () => { throw new Error('Unexpected push'); } }, authorize);
    const run = transport.handleMessage({ id: 'c'.repeat(64), action: 'git_fetch', payload: intent }, { env: { rootDir: '/workspace', runId: 'workspace', runToken: 'runner', backendHttpUrl: 'https://control.example' }, sendResp: response => responses.push(response) });
    if (mode === 'lost') {
      await assert.rejects(run, /outcome is unknown/);
      assert.equal(responses.length, 0);
      assert.equal(applies, 1);
    }
    else {
      await run;
      assert.equal(responses[0]?.success, false);
      assert.equal(applies, 0);
    }
  }
});

test('local push rechecks grant, cancellation, expiry and source binding before using missing advertised objects', async () => {
  for (const mode of ['denied', 'cancelled', 'expired', 'changed'] as const) {
    const controller = new AbortController(), responses: ActionResponse[] = [], phases: string[] = [];
    const preparation = { action: 'git_push', intent, remote: 'origin', repositorySha256: 'a'.repeat(64),
      tracking: {}, branch: 'main', oid: 'b'.repeat(40), contents: { fileId: 'f'.repeat(32), bytes: 2, sha256: 'd'.repeat(64) } };
    let delivered = 0;
    const workload: Pick<WorkloadActionClient, 'handleMessage'> = {
      async handleMessage(request, context, before) {
        if (before) {
          const check = await before();
          if (mode === 'cancelled') controller.abort();
          check();
          delivered++;
        }
        context.sendResp({ id: request.id, action: request.action, success: true,
          payload: { ...preparation, ...(before && mode === 'changed' && { oid: 'a'.repeat(40) }) } });
      },
    };
    const operations: IsolatedRemoteOperations = {
      async fetch() { throw new Error('Unexpected fetch'); },
      async push(_prepared, _read, write, _policy, _signal, _beforePush, baselines) {
        await baselines!(['a'.repeat(40)]);
        await write();
        throw new Error('Unexpected write');
      },
    };
    const transport = new ManagedGitRemoteTransport(workload, workload, 3, () => () => {}, operations,
      async ({ runId, commandId, action }, phase) => {
        phases.push(phase);
        if (phase === 'deliver' && mode === 'denied') throw new Error('Revoked');
        return { runId, commandId, action, phase, parentRunId: 'parent', generation: 3, requestHash: 'd'.repeat(64),
          repoUrl: intent.repoUrl, expiresAt: phase === 'deliver' && mode === 'expired' ? '2000-01-01T00:00:00Z' : '2099-01-01T00:00:00Z',
          ...(phase !== 'deliver' && { token: 'private' }) };
      }, async () => policy, true);
    await transport.handleMessage({ id: 'c'.repeat(64), action: 'git_push', payload: intent }, {
      env: { rootDir: '/workspace', runId: 'workspace', runToken: 'runner', backendHttpUrl: 'https://control.example', abortSignal: controller.signal },
      sendResp: response => responses.push(response),
    });
    assert.deepEqual(phases, ['read', 'deliver']);
    assert.equal(delivered, mode === 'changed' ? 1 : 0);
    assert.equal(responses[0]?.success, false);
  }
});

test('reserved internal actions cannot bypass supervisor remote authorization', async () => {
  const responses: ActionResponse[] = [];
  const transport = new ManagedGitRemoteTransport({ handleMessage: async () => { throw new Error('Unexpected fallback'); } },
    { handleMessage: async () => { throw new Error('Unexpected workload'); } }, 3, () => { throw new Error('Unexpected authority'); });
  for (const action of [GIT_REMOTE_PREPARE, GIT_FETCH_APPLY]) await transport.handleMessage({ id: 'original', action, payload: {} },
    { env: { rootDir: '/workspace' }, sendResp: response => responses.push(response) });
  assert.equal(responses.length, 2);
  assert(responses.every(response => !response.success));
});

test('push refusal before transport is deterministic; lost remote result stays unknown and replaced socket cannot write', async () => {
  for (const mode of ['denied', 'lost', 'replaced'] as const) {
    const responses: ActionResponse[] = [];
    let connected = true, entered = 0;
    const preparation = { action: 'git_push' as const, intent, remote: 'origin', repositorySha256: 'a'.repeat(64), tracking: {}, branch: 'main', oid: 'b'.repeat(40), contents: data };
    const workload: Pick<WorkloadActionClient, 'handleMessage'> = { handleMessage: async (request, context) => context.sendResp({ id: request.id, action: request.action, success: true, payload: preparation }) };
    const authorize: ConstructorParameters<typeof ManagedGitRemoteTransport>[5] = async ({ runId, commandId, action }, phase) => {
      if (mode === 'denied' && phase === 'write') throw new Error('Revoked write permission');
      return { runId, commandId, action, phase, parentRunId: 'parent', generation: 3, requestHash: 'd'.repeat(64), repoUrl: 'https://github.com/owner/private.git', expiresAt: '2099-01-01T00:00:00Z', token: 'private' };
    };
    const operations: IsolatedRemoteOperations = {
      fetch: async () => { throw new Error('Unexpected fetch'); }, push: async (_prepared, _read, write, _policy, _signal, beforePush) => {
        await write();
        if (mode === 'replaced') connected = false;
        beforePush();
        entered++;
        throw new Error('Lost remote result');
      }
    };
    const transport = new ManagedGitRemoteTransport({ handleMessage: async () => { } }, workload, 3, () => () => { if (!connected) throw new Error('Original socket closed'); }, operations, authorize, async () => policy);
    const result = transport.handleMessage({ id: 'c'.repeat(64), action: 'git_push', payload: intent }, { env: { rootDir: '/workspace', runId: 'workspace', runToken: 'runner', backendHttpUrl: 'https://control.example' }, sendResp: response => responses.push(response) });
    if (mode === 'lost') {
      await assert.rejects(result, /outcome is unknown/);
      assert.equal(entered, 1);
      assert.equal(responses.length, 0);
    }
    else {
      await result;
      assert.equal(entered, 0);
      assert.equal(responses[0]?.success, false);
    }
  }
});
