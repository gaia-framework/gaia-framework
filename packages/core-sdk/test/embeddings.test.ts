import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EmbeddingsClient } from '../src/clients/EmbeddingsClient';
import type { Transport } from '../src/transport';

test('document upload sends multipart bytes and preserves cancellation without setting a boundary manually', async () => {
  const signal = new AbortController().signal;
  const client = new EmbeddingsClient({
    request: async (path, init, token) => {
      assert.equal(path, '/embeddings/documents');
      assert.equal(init.signal, signal);
      assert.equal(token, 'synthetic-token');
      assert.equal(new Headers(init.headers).has('Content-Type'), false);
      const body = init.body as FormData;
      assert.equal(body.get('requestId'), 'synthetic-id');
      assert.equal(await (body.get('file') as Blob).text(), 'Original bytes');
      return Response.json({ id: 'synthetic-id' }, { status: 202 });
    },
  });

  assert.deepEqual(
    await client.uploadDocument(new Blob(['Original bytes']), 'Manual.txt', 'synthetic-id', {
      signal,
      token: 'synthetic-token',
    }),
    { id: 'synthetic-id' },
  );
});

test('document downloads retain original MIME and encoded owner-resource paths', async () => {
  const client = new EmbeddingsClient({
    request: async (path) => {
      assert.equal(path, '/embeddings/documents/document%2Fid/content');
      return new Response('%PDF-fixture', { headers: { 'Content-Type': 'application/pdf' } });
    },
  });

  const blob = await client.downloadDocument('document/id');
  assert.equal(blob.type, 'application/pdf');
  assert.equal(await blob.text(), '%PDF-fixture');
});

test('knowledge import metadata is additive and preserves cancellation and credentials', async () => {
  const signal = new AbortController().signal;
  const client = new EmbeddingsClient({
    request: async (path, init, token) => {
      assert.equal(path, '/embeddings');
      assert.equal(init.signal, signal);
      assert.equal(token, 'fixture-token');
      assert.deepEqual(JSON.parse(String(init.body)), { text: 'Reference text', sourceName: 'Manual.md' });
      return Response.json({ embeddings: [] }, { status: 201 });
    },
  } satisfies Transport);

  assert.deepEqual(
    await client.createEmbedding(
      { text: 'Reference text', sourceName: 'Manual.md' },
      {
        signal,
        token: 'fixture-token',
      },
    ),
    { embeddings: [] },
  );
});

test('knowledge listing preserves paging, custom headers and abort signal', async () => {
  const signal = new AbortController().signal;
  const headers = { 'x-fixture': 'list' };
  const page = { items: [], hasMore: false };
  const client = new EmbeddingsClient({
    request: async (path, init, token) => {
      assert.equal(path, '/embeddings/imports?offset=20&limit=20');
      assert.equal(init.method, 'GET');
      assert.equal(init.signal, signal);
      assert.deepEqual(init.headers, headers);
      assert.equal(token, 'fixture-token');
      return Response.json(page);
    },
  } satisfies Transport);

  assert.deepEqual(await client.listImports(20, 20, { signal, headers, token: 'fixture-token' }), page);
});

test('knowledge deletion accepts an empty 204 and encodes the resource identifier', async () => {
  const signal = new AbortController().signal;
  const client = new EmbeddingsClient({
    request: async (path, init) => {
      assert.equal(path, '/embeddings/imports/synthetic%2Fid');
      assert.equal(init.method, 'DELETE');
      assert.equal(init.signal, signal);
      return new Response(null, { status: 204 });
    },
  } satisfies Transport);

  await client.deleteImport('synthetic/id', { signal });
});

test('failed deletion is not retried or treated as success', async () => {
  let calls = 0;
  const client = new EmbeddingsClient({
    request: async () => {
      calls++;
      return Response.json({ error: 'Not found' }, { status: 404 });
    },
  } satisfies Transport);

  await assert.rejects(client.deleteImport('absent'), /404/);
  assert.equal(calls, 1);
});
