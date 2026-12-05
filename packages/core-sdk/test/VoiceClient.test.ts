import assert from 'node:assert/strict';
import test from 'node:test';
import { VoiceClient } from '../src/clients/VoiceClient.js';

test('voice creation retains multipart bytes and returns the saved identity', async () => {
  const sample = new File(['recording'], 'sample.webm', { type: 'audio/webm' });
  const signal = new AbortController().signal;
  const owned = { id: 'saved', name: 'Personal', provider: 'elevenlabs' };
  const client = new VoiceClient({
    request: async (path, init) => {
      assert.equal(path, '/voices/clone');
      assert.equal(init.signal, signal);
      const body = init.body as FormData;
      const file = body.get('files') as File;
      assert.equal(file.type, 'audio/webm');
      assert.equal(await file.text(), 'recording');

      return Response.json(owned);
    },
  });

  assert.deepEqual(
    await client.createVoice({ name: 'Personal', description: '', file: sample }, { signal }),
    owned,
  );
  assert.equal(
    await client.cloneVoice({ name: 'Personal', description: '', file: sample }, { signal }),
    undefined,
  );
});

test('unnamed voice creation preserves all sample names and bytes in order', async () => {
  const files = ['one', 'two', 'three'].map(text => new File([text], text + '.wav', { type: 'audio/wav' }));
  let requests = 0;
  const client = new VoiceClient({ request: async (_path, init) => {
    requests++;
    const form = init.body as FormData;
    assert.equal(form.has('name'), false);
    const samples = form.getAll('files') as File[];
    assert.deepEqual(samples.map(file => file.name), files.map(file => file.name));
    assert.deepEqual(await Promise.all(samples.map(file => file.text())), ['one', 'two', 'three']);
    return Response.json({ id: 'assigned' });
  } });
  assert.equal((await client.createVoice({ description: '', files })).id, 'assigned');
  for (const invalid of [[], [...files, files[0]]]) {
    await assert.rejects(client.createVoice({ description: '', files: invalid }), RangeError);
  }
  assert.equal(requests, 1);
});

test('exposes MiniMax cloning while preserving default-provider availability', async () => {
  const capabilities = { available: false, provider: 'elevenlabs', providers: ['minimax'] };
  const client = new VoiceClient({ request: async () => Response.json(capabilities) });
  assert.deepEqual(await client.getCloningCapabilities(), capabilities);
});

test('older servers fail closed for cloning capability discovery', async () => {
  const client = new VoiceClient({ request: async () => new Response(null, { status: 404 }) });

  assert.equal((await client.getCloningCapabilities()).available, false);
});

test('deletion encodes the owned GAIA identity and passes cancellation', async () => {
  const signal = new AbortController().signal;
  const client = new VoiceClient({
    request: async (path, init) => {
      assert.equal(path, '/voices/owned%2Fid');
      assert.equal(init.method, 'DELETE');
      assert.equal(init.signal, signal);

      return new Response(null, { status: 204 });
    },
  });

  await client.deleteVoice('owned/id', { signal });
});
