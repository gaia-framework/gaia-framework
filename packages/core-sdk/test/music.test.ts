import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MusicClient } from '../src/clients/MusicClient';
import { ModelsClient } from '../src/clients/ModelsClient';
import type { Transport } from '../src/transport';

test('selects the music catalog and submits one library request without provider state', async () => {
  const signal = new AbortController().signal;
  const paths: string[] = [];
  const request = { model: 'google/lyria-4', prompt: 'Add strings', editMediaId: 'saved-track' };
  const transport: Transport = {
    async request(path, init) {
      paths.push(path);
      if (path.includes('models')) return Response.json({ models: [{ id: request.model }] });
      assert.equal(init?.signal, signal);
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(String(init.body)), request);
      return Response.json({ media: [{ id: 'new-song' }], completionNotified: true });
    },
  };

  const { models } = await new ModelsClient(transport).getModels('music');
  assert.equal(models[0].id, request.model);
  const response = await new MusicClient(transport).generateMusic(request, { signal, delivery: 'library' });
  assert.deepEqual(paths, ['/models?type=music', '/music?delivery=library']);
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
