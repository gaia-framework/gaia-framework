import assert from 'node:assert/strict';
import test from 'node:test';
import { mintGithubToken } from './index.js';

test('mintGithubToken preserves the compatible request body', async () => {
  const originalFetch = globalThis.fetch;
  let requestBody: unknown;
  globalThis.fetch = async (_input, init) => {
    requestBody = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({
      token: 'credential',
      expiresAt: '2026-08-15T18:00:00.000Z',
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    const result = await mintGithubToken(
      'http://127.0.0.1:3001',
      'run-token',
      'run-1',
      'clone',
      'https://github.com/owner/repository.git',
    );
    assert.deepEqual(requestBody, {
      purpose: 'clone',
      repoUrl: 'https://github.com/owner/repository.git',
      runId: 'run-1',
    });
    assert.deepEqual(result, {
      token: 'credential',
      expiresAt: '2026-08-15T18:00:00.000Z',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('mintGithubToken does not expose backend response bodies', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('provider private key and database details', { status: 500 });

  try {
    await assert.rejects(
      mintGithubToken(
        'http://127.0.0.1:3001',
        'run-token',
        'run-1',
        'push',
        'https://github.com/owner/repository.git',
      ),
      error => error instanceof Error
        && error.message === 'GitHub credential request failed with status 500',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
