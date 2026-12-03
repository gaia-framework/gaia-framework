import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ActionContext, ActionResponse } from '@gaia-framework/action-executor-core';
import { publishArtifacts } from './publishArtifacts.js';

test('publishArtifacts streams a bounded artifact to the configured API root', async () => {
  const root = await createWorkspace();
  const responses: ActionResponse[] = [];
  const originalFetch = globalThis.fetch;
  let request: { url: string; headers: Headers; body: Buffer } | undefined;
  globalThis.fetch = async (input, init) => {
    const chunks: Buffer[] = [];
    for await (const chunk of init?.body as unknown as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
    request = { url: String(input), headers: new Headers(init?.headers), body: Buffer.concat(chunks) };
    return new Response(JSON.stringify({ mediaId: 'media-1', path: 'artifacts/project.zip' }), {
      status: 201,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    await publishArtifacts(
      { artifacts: [{ path: 'artifacts/project.zip', displayName: 'Completed project' }] },
      createContext(root, responses),
    );

    assert.equal(responses[0]?.success, true);
    assert.equal(request?.url, 'https://api.example.test/v1/workspaces/runs/run-1/artifacts');
    assert.equal(request?.headers.get('authorization'), 'Bearer run-token');
    assert.equal(decodeURIComponent(request?.headers.get('x-gaia-artifact-path') ?? ''), 'artifacts/project.zip');
    assert.equal(request?.body.toString(), 'PK-safe-archive');
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test('publishArtifacts rejects traversal and symlinked files before any upload', async () => {
  const root = await createWorkspace();
  const responses: ActionResponse[] = [];
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; return new Response(null, { status: 500 }); };
  await writeFile(path.join(root, 'secret.zip'), 'secret');

  try {
    await publishArtifacts({ artifacts: [{ path: '../secret.zip' }] }, createContext(root, responses));
    await symlink(path.join(root, 'secret.zip'), path.join(root, 'artifacts', 'linked.zip'));
    await publishArtifacts({ artifacts: [{ path: 'artifacts/linked.zip' }] }, createContext(root, responses));

    assert.equal(fetchCalls, 0);
    assert.equal(responses.every(response => response.success === false), true);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

async function createWorkspace(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'gaia-artifact-action-'));
  await mkdir(path.join(root, 'artifacts'), { mode: 0o700 });
  await writeFile(path.join(root, 'artifacts', 'project.zip'), 'PK-safe-archive', { mode: 0o600 });
  return root;
}

function createContext(rootDir: string, responses: ActionResponse[]): ActionContext {
  return {
    sendResp: response => responses.push(response),
    env: {
      rootDir,
      backendHttpUrl: 'https://api.example.test/v1',
      runToken: 'run-token',
      runId: 'run-1',
    },
    messageId: 'message-1',
    action: 'workspace_artifacts_publish',
  };
}
