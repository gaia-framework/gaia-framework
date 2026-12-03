import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { get } from 'node:http';
import { startNativeVoiceAcceptanceBridge } from '../../acceptance/voice/support/NativeVoiceAcceptanceBridge.ts';

describe('Private native voice acceptance bridge', () => {
  let directory: string;
  let bridge: Awaited<ReturnType<typeof startNativeVoiceAcceptanceBridge>> | undefined;
  const session = { apiBaseUrl: 'http://127.0.0.1:54321/api/v1/', accessToken: 'synthetic-access',
    refreshToken: 'synthetic-refresh', clientId: 'gaia-android', expiresAt: '2030-01-01T00:00:00Z' };

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-native-voice-bridge-test-'));
    await writeFile(join(directory, 'session.json'), JSON.stringify(session));
    await writeFile(join(directory, 'input.pcm'), Buffer.from([1, 0, 2, 0]));
  });
  afterEach(async () => { await bridge?.close(); bridge = undefined; await rm(directory, { recursive: true, force: true }); });

  const settings = () => ({ sessionPath: join(directory, 'session.json'), pcmPath: join(directory, 'input.pcm'),
    resultPath: join(directory, 'result.json') });

  it('serves only explicit native credentials and original PCM without opening a provider connection', async () => {
    await writeFile(join(directory, 'session.json'), JSON.stringify({ ...session, unrelatedPrivateSetting: 'omit' }));
    bridge = await startNativeVoiceAcceptanceBridge(settings());

    const response = await fetch(`${bridge.base}/session`);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), null);
    assert.deepEqual(await response.json(), session);
    assert.deepEqual(Buffer.from(await (await fetch(`${bridge.base}/pcm`)).arrayBuffer()), Buffer.from([1, 0, 2, 0]));
    assert.equal((await fetch(`${bridge.base}/session?token=unused`)).status, 404);
    const foreignHostStatus = await new Promise<number | undefined>((done, reject) => {
      get(`${bridge!.base}/session`, { headers: { host: 'foreign.example' } }, response => {
        response.resume();
        done(response.statusCode);
      }).once('error', reject);
    });
    assert.equal(foreignHostStatus, 403);
  });

  it('retains one bounded native result without overwriting prior evidence', async () => {
    bridge = await startNativeVoiceAcceptanceBridge(settings());
    const result = { outputBytes: 48000, completed: true };

    assert.equal((await fetch(`${bridge.base}/result`, { method: 'POST', body: JSON.stringify(result) })).status, 200);
    assert.equal((await fetch(`${bridge.base}/result`, { method: 'POST', body: '{}' })).status, 409);
    assert.equal((await fetch(`${bridge.base}/result`, { method: 'POST', body: 'x'.repeat(262145) })).status, 413);
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'result.json'), 'utf8')), result);
  });

  it('rejects canonical/non-loopback backends and incomplete PCM before binding', async () => {
    for (const apiBaseUrl of ['http://127.0.0.1:3001/api/v1/', 'https://example.test/api/v1/']) {
      await writeFile(join(directory, 'session.json'), JSON.stringify({ ...session, apiBaseUrl }));
      await assert.rejects(startNativeVoiceAcceptanceBridge(settings()));
    }
    await writeFile(join(directory, 'session.json'), JSON.stringify(session));
    await writeFile(join(directory, 'input.pcm'), Buffer.from([1]));

    await assert.rejects(startNativeVoiceAcceptanceBridge(settings()));
  });

  it('automatically closes the disposable bridge at its bounded lifetime', async () => {
    bridge = await startNativeVoiceAcceptanceBridge({ ...settings(), lifetimeMs: 20 });

    await bridge.closed;

    await assert.rejects(fetch(`${bridge.base}/session`));
  });
});
