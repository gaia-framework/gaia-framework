import { realtimeSpeech } from './RealtimeSpeech.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import knex from 'knex';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';
import { generateFixture, wavePcm } from '../voice/fixtures/SyntheticSpeech.js';
import { VoiceSocketPeer } from '../voice/support/VoiceSocketPeer.js';
import { acceptanceVoiceModelId } from '../voice/support/AcceptanceLiveModel.js';
import type { VoiceSessionRecovery } from '../../../../core-sdk/src/voice/VoiceModels.js';

const model = 'openai/gpt-5.4-mini';
const tools = [{ name: 'review_situations' }];
const prompt =
  'Please use the review situations tool to check my current goals. What exactly am I waiting to do next? Name the first step in one sentence. If you cannot access goals say unavailable.';
const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename, options: { readonly: true } },
  useNullAsDefault: true,
});
const marker = /solar map/i;
const chat = (fresh: boolean) =>
  api('/conversations', { title: 'Situation review', model, fresh, assistantId: null });

async function text(fresh: boolean) {
  const { id: conversationId } = await chat(fresh);
  const { runId } = await api('/runs', {
    conversationId,
    model,
    tools,
    content: [{ type: 'text', text: prompt }],
  });
  await waitFor(async () => {
    const run = await api('/runs/' + runId);
    const status = run.status ?? run.run?.status;
    assert(
      !['cancelled', 'failed', 'waiting_for_approval'].includes(status),
      'Chat did not complete: ' + status,
    );
    return status === 'completed' ? true : undefined;
  }, 'situation answer');
  const rows = await db('messages').where({ conversationId }).select('content', 'role');
  assert.equal(
    rows.some((r) => r.role === 'assistant' && marker.test(r.content)),
    !fresh,
    'Expected scope-specific chat response',
  );
  console.log('PASS situation chat', { fresh });
}

async function realtime(fresh: boolean) {
  const { id } = await chat(fresh);
  const path = join(fixture.directory, randomUUID() + '.wav');
  try {
    await generateFixture(
      path,
      false,
      'Use the review situations tool to tell me the next step of my active goal.',
    );
    await realtimeSpeech(id, [wavePcm(await readFile(path))], tools, (_, bytes, _caller, reply) => {
      console.log('Realtime response', { fresh, bytes, hasEvidence: marker.test(reply) });
      assert.equal(marker.test(reply), !fresh);
    });
  } finally {
    await rm(path, { force: true });
  }
}

async function speech(fresh: boolean) {
  const { id: conversationId } = await chat(fresh);
  const path = join(fixture.directory, randomUUID() + '.wav');
  const peer = new VoiceSocketPeer({
    base: new URL(fixture.GAIA_INSIGHTS_FIXTURE_API).origin,
    token: fixture.GAIA_INSIGHTS_FIXTURE_TOKEN,
    conversationId,
    modelId: acceptanceVoiceModelId,
    transport: 'websocket',
    tools,
    syntheticKeepalive: true,
    deadline: Date.now() + 120000,
  });
  try {
    await generateFixture(path, false, prompt);
    const pcm = wavePcm(await readFile(path));
    await peer.connect();
    const id = peer.session.sessionIdentity?.sessionId;
    assert(id);
    const start = peer.events.length;
    await peer.speak(pcm);
    await peer.wait(
      () => peer.events.slice(start).some((e) => e.type === 'voice.audio.delta'),
      'spoken reply',
      45000,
    );
    await peer.waitForOutputQuiet(start);
    const read = async () => (await api('/voice/sessions/' + id)) as VoiceSessionRecovery;
    const reply = (v: VoiceSessionRecovery) =>
      v.entries
        .filter((e) => e.speaker === 'assistant')
        .map((e) => e.text)
        .join(' ');
    const response = await read();
    console.log('Managed response', {
      fresh,
      bytes: peer.audioBytes,
      hasEvidence: marker.test(reply(response)),
      tasks: response.tasks.length,
    });
    assert(peer.audioBytes > 12000);
    assert.equal(marker.test(reply(response)), !fresh);
  } finally {
    try {
      if (peer.session.ready) await peer.end();
    } finally {
      await peer.disconnect();
      await rm(path, { force: true });
    }
  }
}
try {
  const before = await api(root + '/continuity');
  assert(before.situations.some((b: { summary: string }) => marker.test(b.summary)));
  const verify = process.argv.includes('--realtime')
    ? realtime
    : process.argv.includes('--voice')
      ? speech
      : text;
  await verify(false);
  await verify(true);
  assert.equal((await api(root + '/continuity')).revision, before.revision);
} finally {
  await db.destroy();
}
