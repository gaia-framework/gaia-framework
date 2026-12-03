import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ActionContext, ActionResponse } from '@gaia-framework/action-executor-core';
import { publishIsolatedArtifacts } from './publishIsolatedArtifacts.js';

test('snapshots original artifact bytes privately and refuses links to supervisor state', { skip: process.platform !== 'linux' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'gaia-protected-artifact-'));
  const workspace = join(root, 'workspace'), state = join(root, 'private');
  await mkdir(join(workspace, 'artifacts'), { recursive: true });
  await mkdir(state, { mode: 0o700 });
  await writeFile(join(state, 'connection.json'), 'SUPERVISOR_SECRET', { mode: 0o600 });
  await writeFile(join(workspace, 'artifacts', 'original.txt'), 'original bytes');
  const originalFetch = globalThis.fetch;
  let result: ActionResponse | undefined, uploads = 0;
  const context: ActionContext = {
    messageId: 'artifact-one', action: 'publish_artifacts',
    env: { rootDir: workspace, backendHttpUrl: 'https://private.example', runToken: 'PRIVATE_RUN', runId: 'one' }, sendResp: value => { result = value; }
  };
  try {
    globalThis.fetch = async (_input, init) => {
      uploads++;
      assert.equal((init!.headers as Record<string, string>).Authorization, 'Bearer PRIVATE_RUN');
      await writeFile(join(workspace, 'artifacts', 'original.txt'), 'changed by untrusted workload');
      const chunks: Buffer[] = [];
      for await (const chunk of init!.body as unknown as AsyncIterable<Buffer>) chunks.push(chunk);
      assert.equal(Buffer.concat(chunks).toString(), 'original bytes');
      return Response.json({ mediaId: 'captured' });
    };
    await publishIsolatedArtifacts({ artifacts: [{ path: 'artifacts/original.txt' }] }, context, { stateDirectory: state, maximumBytes: 1024 });
    assert(result?.success);
    assert.equal(uploads, 1);
    await symlink(join(state, 'connection.json'), join(workspace, 'artifacts', 'secret.txt'));
    await publishIsolatedArtifacts({ artifacts: [{ path: 'artifacts/secret.txt' }] }, context, { stateDirectory: state, maximumBytes: 1024 });
    assert.equal(result?.success, false);
    assert.equal(uploads, 1);
    await promisify(execFile)('/usr/bin/mkfifo', [join(workspace, 'artifacts', 'fifo.txt')]);
    await publishIsolatedArtifacts({ artifacts: [{ path: 'artifacts/fifo.txt' }] }, context, { stateDirectory: state, maximumBytes: 1024 });
    assert.equal(result?.success, false);
    assert.equal(uploads, 1);
    await symlink(state, join(workspace, 'artifacts', 'linked-parent'));
    await publishIsolatedArtifacts({ artifacts: [{ path: 'artifacts/linked-parent/connection.json' }] }, context, { stateDirectory: state, maximumBytes: 1024 });
    assert.equal(result?.success, false);
    assert.equal(uploads, 1);
    assert.equal(await readFile(join(state, 'connection.json'), 'utf8'), 'SUPERVISOR_SECRET');
    assert.deepEqual(await readdir(state), ['connection.json']);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test('fails and cleans up a staged artifact when a descriptor write stops making progress',
  { skip: process.platform !== 'linux' }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'gaia-artifact-write-'));
    const state = join(root, 'private');
    try {
      await mkdir(join(root, 'artifacts'));
      await mkdir(state, { mode: 0o700 });
      const source = join(root, 'artifacts', 'file.txt');
      await writeFile(source, 'snapshot');
      const probe = await open(source, 'r');
      const prototype = Object.getPrototypeOf(probe);
      await probe.close();
      const write = t.mock.method(prototype, 'write', async () => { throw new Error('Unexpected repeated write'); });
      write.mock.mockImplementationOnce(async () => ({ bytesWritten: 0 }));

      let response: ActionResponse | undefined;
      const context: ActionContext = {
        messageId: 'bounded-write', action: 'publish_artifacts',
        env: { rootDir: root, backendHttpUrl: 'https://private.example', runToken: 'PRIVATE_RUN', runId: 'one' },
        sendResp: result => { response = result; }
      };
      await publishIsolatedArtifacts({ artifacts: [{ path: 'artifacts/file.txt' }] }, context,
        { stateDirectory: state, maximumBytes: 32 });
      assert.equal(write.mock.callCount(), 1);
      assert.equal(response?.success, false);
      assert.deepEqual(await readdir(state), []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
