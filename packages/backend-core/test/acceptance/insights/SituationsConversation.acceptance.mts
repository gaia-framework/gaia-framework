import { realtimeSpeech } from './RealtimeSpeech.mjs';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import knex from 'knex';
import { api, fixture, readPlanningState, waitFor } from './DisposableInsightsOwner.mts';
import { generateFixture, wavePcm } from '../voice/fixtures/SyntheticSpeech.js';
import { VoiceSocketPeer } from '../voice/support/VoiceSocketPeer.js';
import { acceptanceVoiceModelId } from '../voice/support/AcceptanceLiveModel.js';
import type { VoiceSessionRecovery } from '../../../../core-sdk/src/voice/VoiceModels.js';

const model = 'openai/gpt-5.4-mini';
const tools = [{ name: 'review_situations' }];
const budget = process.argv.includes('--budget');
const prompt = budget
  ? 'Which step in my goals fits in fifteen minutes according to the review situations tool?'
  :
  'Please use the review situations tool to check my current goals. What exactly am I waiting to do next? Name the first step in one sentence. If you cannot access goals say unavailable.';
const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename, options: { readonly: true } },
  useNullAsDefault: true,
});
const marker = budget ? /android|compatibility/i : /solar map/i;
async function chat(fresh: boolean) {
  const result = await api('/conversations', {
    title: 'Situation review',
    model,
    fresh,
    assistantId: null,
    ...(budget && { workUpdates: 'on_request' }),
  });
  return z.object({ id: z.string() }).parse(result);
}

async function runQuestion(fresh: boolean, question: string) {
  const { id: conversationId } = await chat(fresh);
  const { runId } = z.object({ runId: z.string() }).parse(await api('/runs', {
    conversationId,
    model,
    tools,
    content: [{ type: 'text', text: question }],
  }));
  const statusSchema = z.object({ status: z.string() });
  const runSchema = z.union([statusSchema, z.object({ run: statusSchema })]);
  await waitFor(async () => {
    const run = runSchema.parse(await api('/runs/' + runId));
    const status = 'status' in run ? run.status : run.run.status;
    assert(
      !['cancelled', 'failed', 'waiting_for_approval'].includes(status),
      'Chat did not complete: ' + status,
    );
    return status === 'completed' ? true : undefined;
  }, 'situation answer');
  return conversationId;
}

async function checkFreshReasoning() {
  const id = await runQuestion(true,
    'I have 20 minutes now. The kitchen needs 30 uninterrupted minutes and an email needs 8. ' +
    'Which can I finish now? Name only the task that fits, using only these facts.');
  const rows = await db('messages').where({ conversationId: id, role: 'assistant' }).select('content');
  assert(rows.some(row => /e-?mail/i.test(row.content)), 'Fresh chat should use caller-supplied facts');
  assert(rows.every(row => !marker.test(row.content)), 'Fresh chat included a private release goal');
  assert.equal(await db('tool_invocations').where({ conversationId: id }).first(), undefined);
  console.log('PASS Fresh chat reasoned from current details without invoking work tools');
}

async function checkQuietWork() {
  const unrelated = await runQuestion(false, 'What causes a rainbow? Explain in one sentence.');
  assert.equal(await db('tool_invocations').where({ conversationId: unrelated }).first(), undefined);
  const comparison = await runQuestion(false,
    'Use review situations to compare the current Android release goal with a what-if scenario where its first milestone takes 45 minutes instead. Do not make changes.');
  const tools = await db('tool_invocations').where({ conversationId: comparison })
    .select('status', 'functionName', 'displayResult');
  assert(tools.every(row => row.functionName === 'review_situations' && row.status === 'completed'));
  const results = tools.map(row => JSON.parse(row.displayResult).value);
  assert(results.some(result => result.current?.milestones[0].minutes === 12 &&
    result.proposed?.milestones[0].minutes === 45), 'Missing read-only effort comparison');
  console.log('PASS unrelated quiet chat made no work calls and hypothetical chat used the scoped comparison');
}

async function text(fresh: boolean) {
  const conversationId = await runQuestion(fresh, prompt);
  if (fresh) assert.equal(await db('tool_invocations').where({ conversationId }).first(), undefined);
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
      budget ? prompt : 'Use the review situations tool to tell me the next step of my active goal.',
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
    // A spoken acknowledgement can finish several seconds before the task
    // result. Wait for the requested evidence, not just the first audio gap.
    const response = fresh ? await read() : await waitFor(async () => {
      const state = await read();
      return marker.test(reply(state)) ? state : undefined;
    }, 'spoken result for the authorized goal');
    await peer.waitForOutputQuiet(start);
    if (fresh) assert.equal(response.tasks.length, 0);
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
  const before = await readPlanningState();
  if (budget) assert(before.goals.some((g: { title: string }) => marker.test(g.title)));
  else assert(before.situations.some((b: { summary: string }) => marker.test(b.summary)));
  const verify = process.argv.includes('--realtime')
    ? realtime
    : process.argv.includes('--voice')
      ? speech
      : text;
  await verify(false);
  await verify(true);
  if (verify === text && budget) {
    await checkQuietWork();
    await checkFreshReasoning();
  }
  assert.equal((await readPlanningState()).revision, before.revision);
} finally {
  await db.destroy();
}
