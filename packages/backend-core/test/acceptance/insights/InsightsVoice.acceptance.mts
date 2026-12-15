import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateFixture, wavePcm } from '../voice/fixtures/SyntheticSpeech.js';
import { setTimeout as delay } from 'node:timers/promises';
import { microphoneClip } from '../memory/FreshVoiceAcceptance.js';
import { VoiceSocketPeer } from '../voice/support/VoiceSocketPeer.js';

const fixture = JSON.parse(await readFile(process.env.GAIA_INSIGHTS_FIXTURE_FILE!, 'utf8'));
const api = fixture.GAIA_INSIGHTS_FIXTURE_API;
const token = fixture.GAIA_INSIGHTS_FIXTURE_TOKEN;
assert.equal(new URL(api).hostname, '127.0.0.1');
async function request(path: string, body?: object, method = body ? 'POST' : 'GET') {
  const result = await fetch(api + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  assert.ok(result.ok, path + ' ' + result.status);
  return result.json();
}
async function callerClip(text: string) {
  if (!process.argv.includes('--local-caller')) return microphoneClip(text);
  const dir = await mkdtemp(join(tmpdir(), 'gaia-insights-caller-'));
  try {
    const file = join(dir, 'speech.wav');
    await generateFixture(file, false, text);
    return wavePcm(await readFile(file));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function verifyCall(fresh: boolean, marker: string) {
  const chat = await request('/conversations', {
    model: 'openai/gpt-5.4-mini',
    title: 'Synthetic commitment',
    fresh,
  });
  const pcm = await callerClip(
    'I will rehearse the ' +
      marker +
      ' presentation tomorrow. That is a firm commitment. Please just acknowledge that in one sentence.',
  );
  const peer = new VoiceSocketPeer({
    base: new URL(api).origin,
    token,
    conversationId: chat.id,
    modelId: 'openai:gpt-live-1.1',
    transport: 'websocket',
    tools: [],
    syntheticKeepalive: true,
    deadline: Date.now() + 120000,
  });
  try {
    await peer.connect();
    const sessionId = peer.session.sessionIdentity?.sessionId;
    assert.ok(sessionId);
    const offer = () => request('/me/insights/voice', { sessionId, conversationId: chat.id });
    const start = peer.events.length;
    await peer.speak(pcm);
    const entered = () =>
      peer.events.slice(start).some((e) => {
        if (!e.type.startsWith('conversation.entry.')) return false;
        const entry = e.payload.entry as { role: string; text: string };
        return entry?.role === 'user' && entry.text?.toLowerCase().includes(marker.toLowerCase());
      });
    await peer.wait(entered, 'final caller words', 45000);
    await peer.wait(
      () => peer.events.slice(start).some((e) => e.type === 'voice.audio.delta'),
      'spoken answer',
      45000,
    );
    await peer.waitForOutputQuiet(start);
    assert.ok(peer.audioBytes > 12000);
    const first = await offer();
    if (fresh || !process.argv.includes('--expect-offer')) assert.equal(first.announcement, null);
    else assert.match(first.announcement, /time-sensitive/);
    assert.equal((await offer()).announcement, null);
    await peer.end();
    console.log('PASS managed voice, caller transcript, returned audio and offer policy', {
      fresh,
      bytes: peer.audioBytes,
    });
  } finally {
    await peer.disconnect();
  }
  return chat.id;
}
async function seedOffer() {
  const time = new Date(Date.now() + 18 * 60000);
  time.setUTCSeconds(0, 0);
  const day = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(time);
  const clock = time.toISOString().slice(11, 16);
  const pledge = 'On ' + day + ' by ' + clock + ' UTC, I agreed to print the map of ';
  const positive = pledge + 'Orion.';
  const conditional = pledge + 'Crux if approved.';
  await request('/memories', { memory: positive });
  await request('/memories', { memory: conditional });
  await request('/me/insights/refresh', {});
  for (let n = 0; n < 40; n++) {
    const { items } = await request('/me/insights');
    assert.ok(!items.some((item: { summary: string }) => item.summary === conditional));
    const match = items.find((item: { summary: string }) => item.summary === positive);
    if (match) {
      assert.equal(match.urgent, true);
      assert.equal(match.expiresAt, time.toISOString());
      console.log('PASS explicit day-first time, exact expiry and conditional exclusion');
      return;
    }
    await delay(1000);
  }
  throw new Error('Synthetic urgent commitment did not reach the disposable inbox');
}

async function main() {
  const preferences = await request('/me/insights/preferences');
  const settings = await request(
    '/me/insights/preferences',
    { revision: preferences.revision, voice: true, quietStart: '00:00', quietEnd: '00:00' },
    'PATCH',
  );
  try {
    if (process.argv.includes('--expect-offer')) await seedOffer();
    const fresh = await verifyCall(true, 'lighthouse');
    const ordinary = await verifyCall(false, 'alpine');
    await request('/memories/organize', { projectId: null });
    for (let i = 0; i < 60; i++) {
      const feed = await request('/me/insights');
      const sourceIds = feed.items.flatMap((item: { evidence: { conversationId: string }[] }) =>
        item.evidence.map((e) => e.conversationId),
      );
      assert.ok(!sourceIds.includes(fresh));
      if (sourceIds.includes(ordinary)) {
        const { memories } = await request('/memories/learned');
        const preferences = memories.filter((m: { kind: string }) => m.kind === 'user_model');
        assert.equal(preferences.length, 0, 'A single reply instruction became a lasting preference');
        console.log('PASS voice to consolidation to proactive inbox and Fresh exclusion');
        return;
      }
      await delay(2000);
    }
    throw new Error('No attributable voice commitment reached the active inbox');
  } finally {
    await request(
      '/me/insights/preferences',
      {
        revision: settings.revision,
        voice: preferences.voice,
        quietStart: preferences.quietStart,
        quietEnd: preferences.quietEnd,
      },
      'PATCH',
    );
  }
}
await main().catch((error) => {
  console.error(error.name, error.status ?? '', error.message.slice(0, 140));
  process.exitCode = 1;
});
