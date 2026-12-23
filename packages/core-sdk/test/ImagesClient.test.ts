import assert from 'node:assert/strict';
import test from 'node:test';
import { ImagesClient } from '../src/clients/ImagesClient.js';

test('uploads the selection separately and sends the optional IDs on the subsequent edit', async () => {
  const signal = new AbortController().signal;
  const dataUrl = 'data:image/png;base64,fixture';
  const seen: unknown[] = [];
  const client = new ImagesClient({ request: async (path, init, token) => {
    assert.equal(init.signal, signal);
    assert.equal(token, 'owner');
    seen.push([path, JSON.parse(String(init.body))]);
    return Response.json({ mediaId: 'mask' });
  } });
  const { mediaId } = await client.uploadEditMask('source', dataUrl, { signal, token: 'owner' });
  const edit = { inputMediaIds: ['source'], prompt: 'Paint this area', maskMediaId: mediaId };
  await client.editImage(edit, { signal, token: 'owner', idempotencyKey: 'operation' });
  assert.deepEqual(seen, [['/images/edits/masks', { maskSourceMediaId: 'source', dataUrl }], ['/images/edits', edit]]);
});

test('editing sends canonical ordered IDs, idempotency and cancellation without any provider references', async () => {
  const signal = new AbortController().signal;
  const input = { inputMediaIds: ['source-b', 'source-a'], prompt: 'Make it blue', model: 'openai/gpt-image-2' };
  const client = new ImagesClient({ request: async (path, init, token) => {
    assert.equal(path, '/images/edits'); assert.equal(init.signal, signal); assert.equal(token, 'owner-token');
    assert.equal(new Headers(init.headers).get('Idempotency-Key'), 'operation-1');
    assert.equal(new Headers(init.headers).get('X-GAIA-CSRF'), 'csrf');
    assert.deepEqual(JSON.parse(String(init.body)), input);
    return Response.json({ operationId: 'operation-1', model: input.model, images: [{ type: 'image', mediaId: 'result' }] });
  } });
  const result = await client.editImage(input, { idempotencyKey: 'operation-1', signal, token: 'owner-token', headers: { 'X-GAIA-CSRF': 'csrf' } });
  assert.equal(result.images[0].mediaId, 'result');
});

test('editing preserves conflict codes and requires an idempotency key', async () => {
  let requests = 0;
  const client = new ImagesClient({ request: async () => { requests++; return Response.json({ code: 'image_edit_key_conflict', error: 'Different edit' }, { status: 409 }); } });
  const input = { inputMediaIds: ['source'], prompt: 'Edit' };
  await assert.rejects(client.editImage(input, { idempotencyKey: '' }), /idempotency/);
  assert.equal(requests, 0);
  await assert.rejects(client.editImage(input, { idempotencyKey: 'same-key' }), { code: 'image_edit_key_conflict', status: 409 });
  assert.equal(requests, 1);
});

test('new output controls serialize identically for generation and editing', async () => {
  const controls = { model: 'openai/gpt-image-2.5-flare', quality: 'max' as const, background: 'transparent' as const,
    outputFormat: 'webp' as const, outputCompression: 80, size: '1536x864' as const };
  const seen: unknown[] = [];
  const client = new ImagesClient({ request: async (_path, init) => { seen.push(JSON.parse(String(init.body))); return Response.json({ images: [] }); } });
  await client.generateImage({ prompt: 'test', ...controls });
  await client.editImage({ inputMediaIds: ['source'], prompt: 'test', ...controls }, { idempotencyKey: 'new' });
  assert.deepEqual(seen, [{ prompt: 'test', ...controls }, { inputMediaIds: ['source'], prompt: 'test', ...controls }]);
});

test('GIF animation controls serialize identically for generation and editing', async () => {
  const controls = { model: 'openai/gpt-image-2.6-flare', outputFormat: 'gif' as const,
    frameCount: 8, frameDurationMs: 120, size: 'auto' as const };
  const seen: unknown[] = [];
  const client = new ImagesClient({ request: async (_path, init) => {
    seen.push(JSON.parse(String(init.body)));
    return Response.json({ images: [] });
  } });
  await client.generateImage({ prompt: 'test', ...controls });
  await client.editImage({ inputMediaIds: ['source'], prompt: 'test', ...controls }, { idempotencyKey: 'gif' });
  assert.deepEqual(seen, [{ prompt: 'test', ...controls }, { inputMediaIds: ['source'], prompt: 'test', ...controls }]);
});

test('forwards image model, count, aspect ratio and cancellation without changing defaults', async () => {
  const controller = new AbortController();
  const client = new ImagesClient({ request: async (path, init) => {
    assert.equal(path, '/images'); assert.equal(init.signal, controller.signal);
    assert.deepEqual(JSON.parse(String(init.body)), { prompt: 'test', model: 'meta/muse-image-1.0', numberOfImages: 2, size: '1024x1024' });
    return Response.json({ images: [], media: [] });
  } });
  await client.generateImage({ prompt: 'test', model: 'meta/muse-image-1.0', numberOfImages: 2, size: '1024x1024', signal: controller.signal });
});

test('prefers RequestOptions cancellation while preserving the params signal fallback', async () => {
  const paramsSignal = new AbortController().signal;
  const optionsSignal = new AbortController().signal;
  const client = new ImagesClient({ request: async (_path, init, token) => {
    assert.equal(init.signal, optionsSignal);
    assert.equal(token, 'test-token');
    assert.deepEqual(JSON.parse(String(init.body)), { prompt: 'test' });
    return Response.json({ images: [], media: [] });
  } });
  await client.generateImage({ prompt: 'test', signal: paramsSignal }, { signal: optionsSignal, token: 'test-token' });
  await client.generateImage({ prompt: 'test' }, { signal: optionsSignal, token: 'test-token' });
});

test('keeps original generation, explicit design, and prepared layer requests distinct', async () => {
  const bodies: unknown[] = [];
  const client = new ImagesClient({ request: async (path, init) => {
    assert.equal(path, '/images/layer-documents');
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ svg: '<svg />' });
  } });

  const design = { model: 'ideogram/ideogram-4-6', prompt: 'Separate the boat', editableText: false };
  await client.createLayerDocument('source');
  await client.createLayerDocument('source', design);
  await client.createLayerDocument('source', { layerDocumentId: 'prepared' });
  assert.deepEqual(bodies, [
    { sourceMediaId: 'source' },
    { sourceMediaId: 'source', ...design },
    { sourceMediaId: 'source', layerDocumentId: 'prepared' },
  ]);
});
