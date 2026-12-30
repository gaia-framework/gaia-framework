import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { generateFixture, wavePcm } from '../../voice/fixtures/SyntheticSpeech.ts';
import { VoiceSocketPeer } from '../../voice/support/VoiceSocketPeer.ts';

export function speechProbe(base: string, login: Response, directory: string) {
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .find((value) => value.startsWith('gaia_access=') || value.startsWith('__Host-gaia_access='));
  assert(cookie);
  const token = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
  return async (conversationId: string) => {
    const path = join(directory, 'sample.wav');
    await generateFixture(path, false, 'Hello. Please say good morning to me.');
    const samples = wavePcm(await readFile(path));
    let first = 0;
    const start = Date.now();
    const peer = new VoiceSocketPeer({
      base,
      conversationId,
      token,
      modelId: 'openai:gpt-live-1.2',
      voice: 'marin',
      transport: 'websocket',
      tools: [],
      syntheticKeepalive: true,
      deadline: start + 60000,
      onNonSilentOutput: (_, time) => {
        first ||= time;
      },
    });
    try {
      await peer.connect();
      const ready = Date.now();
      await peer.speak(samples);
      await peer.waitForOutputQuiet();
      assert(first > 0 && peer.audioBytes > 0);
      console.log('Synthetic voice', { readyMs: ready - start, firstAudioFromInputStartMs: first - ready });
      await peer.end();
    } finally {
      await peer.disconnect();
    }
  };
}
