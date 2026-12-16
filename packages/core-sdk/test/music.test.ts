import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MusicClient } from '../src/clients/MusicClient';
import type { Transport } from '../src/transport';

test('selects the music catalog and submits one library request without provider state', async () => {
  const signal = new AbortController().signal;
  const paths: string[] = [];
  const request = { model: 'google/lyria-4', prompt: 'Add strings', editMediaId: 'saved-track' };
  const transport: Transport = {
    async request(path, init) {
      paths.push(path);
      assert.equal(init?.signal, signal);
      if (path === '/music/models') {
        assert.equal(init.method, 'GET');
        return Response.json({ models: [{ id: request.model }], defaultModel: request.model });
      }
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(String(init.body)), request);
      return Response.json({ media: [{ id: 'new-song' }], completionNotified: true });
    },
  };

  const client = new MusicClient(transport);
  const { models, defaultModel } = await client.listModels({ signal });
  assert.equal(models[0].id, request.model);
  assert.equal(defaultModel, request.model);
  const response = await client.generateMusic(request, { signal, delivery: 'library' });
  assert.deepEqual(paths, ['/music/models', '/music?delivery=library']);
  assert.equal(response.media[0].id, 'new-song');
  assert.equal(response.completionNotified, true);
});

test('preserves an uncertain outcome without replaying the paid generation', async () => {
  let count = 0;
  const client = new MusicClient({
    async request() {
      count++;
      return Response.json({ code: 'music_save_failed', error: 'Check library', uncertain: true, completionNotified: true }, { status: 502 });
    },
  });
  await assert.rejects(client.generateMusic({ prompt: 'Jazz' }), {
    code: 'music_save_failed', uncertain: true, completionNotified: true, status: 502,
  });
  assert.equal(count, 1);
});
