import { realtimeSpeech } from './RealtimeSpeech.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import knex from 'knex';
import { api, fixture, waitFor } from './DisposableInsightsOwner.mts';
import { generateFixture, wavePcm } from '../voice/fixtures/SyntheticSpeech.js';
import { VoiceSocketPeer } from '../voice/support/VoiceSocketPeer.js';
import { acceptanceVoiceModelId } from '../voice/support/AcceptanceLiveModel.js';
import type { VoiceSessionRecovery } from '../../../../core-sdk/src/voice/VoiceModels.js';

const model = 'openai/gpt-5.4-mini';
const briefing = process.argv.includes('--briefing');
const tools = [{ name: briefing ? 'get_briefing' : 'list_activity' }];
const prompt = briefing
  ? 'Use the get briefing tool to say my latest assignment title exactly.'
  : 'Use the list activity tool to read my latest assignment title aloud.';
const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename, options: { readonly: true } },
  useNullAsDefault: true,
});
const marker = /lunar atlas/i;
const chat = (fresh: boolean) =>
  api('/conversations', { title: 'Activity review', model, fresh, assistantId: null });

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
  }, 'assignment answer');
  const rows = await db('messages').where({ conversationId }).select('content', 'role');
  assert.equal(
    rows.some((r) => r.role === 'assistant' && marker.test(r.content)),
    !fresh,
    'Expected scope-specific chat response',
  );
  console.log('PASS assignment chat', { fresh });
}

async function realtime(fresh: boolean) {
  const { id } = await chat(fresh);
  const path = join(fixture.directory, randomUUID() + '.wav');
  try {
    await generateFixture(path, false, prompt);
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
    // Wait for the delegated result, not just the initial spoken acknowledgment.
    const response = fresh
      ? await waitFor(async () => {
          const session = await read();
          const settled = session.tasks.every((task) =>
            ['completed', 'failed', 'cancelled', 'superseded'].includes(task.status),
          );
          return settled && reply(session).trim() ? session : undefined;
        }, 'final Fresh response')
      : await waitFor(async () => {
          const session = await read();
          return marker.test(reply(session)) ? session : undefined;
        }, 'spoken assignment evidence');
    await peer.waitForOutputQuiet(start);
    console.log('Managed response', {
      fresh,
      bytes: peer.audioBytes,
      hasEvidence: marker.test(reply(response)),
      tasks: response.tasks.map((task) => task.status),
    });
    assert(peer.audioBytes > 12000);
    const final = await read();
    assert.equal(marker.test(reply(final)), !fresh);
    if (fresh) {
      const rows = await db('messages').where({ conversationId }).select('content');
      assert(
        !rows.some((row) => marker.test(row.content)),
        'Private assignment appeared in a Fresh conversation',
      );
    }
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
  const before = await api('/me/activity/summary');
  const draft = await api('/me/delegations/proposals', {
    objective: 'Prepare the lunar atlas',
    permission: 'track',
    steps: ['Review the final drawing'],
  });
  const assignment = await api('/me/delegations', {
    proposalId: draft.id,
    revision: draft.revision,
    requestId: randomUUID(),
  });
  assert.equal(assignment.status, 'waiting');
  const verify = process.argv.includes('--realtime')
    ? realtime
    : process.argv.includes('--voice')
      ? speech
      : text;
  await verify(false);
  await verify(true);
  assert.equal((await api('/me/activity/summary')).active, before.active + 1);
  assert.equal((await api('/me/delegations/' + draft.id)).revision, assignment.revision);
  await api('/me/delegations/' + draft.id + '/commands', {
    command: 'stop',
    revision: assignment.revision,
    requestId: randomUUID(),
  });
} finally {
  await db.destroy();
}
