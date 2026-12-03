import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VoiceClient } from '../src/clients/VoiceClient';

const params = { name: 'voice', description: 'sample', file: new File(['sample'], 'sample.wav', { type: 'audio/wav' }) };

test('voice clone uploads preserve bytes, field names and authentication', async () => {
  const client = new VoiceClient({ request: async (path, init, token) => {
    assert.equal(path, '/voices/clone');
    assert.equal(token, 'owner');
    const body = init.body as FormData;
    assert.equal(body.get('name'), 'voice');
    assert.equal(body.get('description'), 'sample');
    assert.equal(await (body.get('files') as File).text(), 'sample');
    return Response.json({ id: 'voice' });
  } });
  await client.cloneVoice(params, { token: 'owner' });
});

test('voice clone exposes configured server limits to callers', async () => {
  const client = new VoiceClient({ request: async () => Response.json({
    code: 'voice_upload_too_large', error: 'Configured limit is 12 sample bytes.',
  }, { status: 413 }) });
  await assert.rejects(client.cloneVoice(params), /Configured limit is 12 sample bytes/);
});

test('voice clone handles proxy HTML and malformed error bodies without leaking them', async () => {
  for (const body of ['<html>proxy failure</html>', '{"error":{"nested":"invalid"}}']) {
    const client = new VoiceClient({ request: async () => new Response(body, { status: 413 }) });
    await assert.rejects(client.cloneVoice(params), /Voice sample upload is too large/);
  }
});
