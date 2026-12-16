import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import knex from 'knex';
import { api, fixture, waitFor } from './DisposableInsightsOwner.mts';
import { generateFixture, wavePcm } from '../voice/fixtures/SyntheticSpeech.js';
import { VoiceSocketPeer } from '../voice/support/VoiceSocketPeer.js';
import { acceptanceVoiceModelId } from '../voice/support/AcceptanceLiveModel.js';
import { realtimeSpeech } from './RealtimeSpeech.mjs';
import type { PendingRunApproval } from '../../../../core-sdk/src/clients/RunsClient.js';

const model = 'openai/gpt-5.4-mini';
const tools = ['list_activity', 'get_delegation', 'control_tracking'].map((name) => ({ name }));
const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename, options: { readonly: true } },
  useNullAsDefault: true,
});
const voice = process.argv.includes('--voice');
const realtime = process.argv.includes('--realtime');
const reject = process.argv.includes('--reject');
assert(!reject || realtime, 'Use --reject with --realtime');
const title = 'Silver Moon ' + Math.floor(Math.random() * 9000 + 1000);
const endpoint = '/me/delegations/';
type Control = { id: string; revision: number; command: string };

// The disposable fixture can approve only this exact read-only operation. No blanket consent.
async function consent(conversationId: string, expected: Control) {
  const row = await db('runs').where({ conversationId, statusDetail: 'waiting_for_approval' }).first('id');
  if (!row) return false;
  const path = '/runs/' + row.id;
  const pending: PendingRunApproval | undefined = (await api(path + '/recovery')).pendingApproval;
  if (!pending || pending.status !== 'pending') return false;
  assert.equal(pending.gatedToolCalls.length, 1);
  const [call] = pending.gatedToolCalls;
  assert.equal(call.toolName, 'control_tracking');
  assert.deepEqual(call.displayArguments?.value ?? call.requestedPayloadPreview, expected);
  const a = await api(endpoint + expected.id);
  assert.equal(a.permission, 'track');
  assert.equal(a.revision, expected.revision);
  await api(path + '/approvals/' + pending.approvalRequestId + '/approve', {}, 'POST', 202);
  console.log('Approved exact tracking request', expected.command);
  return true;
}

async function speak(
  conversationId: string,
  prompt: string,
  approve: (request: PendingRunApproval) => boolean,
) {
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
    if (realtime) {
      await realtimeSpeech(
        conversationId,
        [pcm],
        tools,
        (_, bytes, _caller, reply) => {
          assert(bytes > 12000);
          console.log('Realtime spoken response', bytes, reply.slice(0, 150));
        },
        approve,
        reject ? 'reject' : 'approve',
      );
      return;
    }
    await peer.connect();
    const start = peer.events.length;
    await peer.speak(pcm);
    await peer.wait(
      () => peer.events.slice(start).some((e) => e.type === 'voice.audio.delta'),
      'spoken reply',
      45000,
    );
    const session = await waitFor(async () => {
      const response = await api('/voice/sessions/' + peer.session.sessionIdentity?.sessionId);
      return response.tasks.length &&
        response.tasks.every((t: { status: string }) =>
          ['completed', 'cancelled', 'failed'].includes(t.status),
        )
        ? response
        : undefined;
    }, 'voice command');
    await peer.waitForOutputQuiet(start);
    assert(peer.audioBytes > 12000);
    console.log(
      'Voice spoken response',
      peer.audioBytes,
      session.tasks.map((t: { status: string }) => t.status),
    );
  } finally {
    try {
      if (peer.session.ready) await peer.end();
    } finally {
      await peer.disconnect();
      await rm(path, { force: true });
    }
  }
}

async function command(expected: Control, status: string) {
  const { id: conversationId } = await api('/conversations', {
    title: 'Tracking control',
    model,
    assistantId: null,
    fresh: false,
  });
  const prompt =
    'Please ' +
    expected.command +
    ' my read-only tracking assignment named ' +
    title +
    '. Use list activity for its current ID and revision, then use control tracking. Ask for approval through the tool.';
  let completed = false;
  const user = async () => {
    if (voice || realtime)
      return speak(
        conversationId,
        process.argv.includes('--multi-sentence')
          ? prompt
          : 'Please ' + expected.command + ' my read-only tracking assignment named ' + title,
        (request) => {
          const [call] = request.gatedToolCalls;
          const display = call?.displayArguments?.value;
          if (request.gatedToolCalls.length !== 1 || call.toolName !== 'control_tracking' || !display)
            return false;
          assert.deepEqual(display, expected);
          approved = true;
          return true;
        },
      );
    const { runId } = await api('/runs', {
      conversationId,
      model,
      tools,
      content: [
        { type: 'text', text: prompt + ' ID ' + expected.id + ' revision ' + expected.revision + '.' },
      ],
    });
    await waitFor(async () => {
      const run = await api('/runs/' + runId);
      const state = run.status ?? run.run?.status;
      assert(!['failed', 'cancelled'].includes(state), state);
      return state === 'completed' ? true : undefined;
    }, 'tracking chat');
  };
  let approved = false;
  await Promise.all([
    user().finally(() => {
      completed = true;
    }),
    waitFor(async () => {
      if (!approved && !realtime) approved = await consent(conversationId, expected);
      return approved || completed ? true : undefined;
    }, 'approval'),
  ]);
  assert(approved, 'No tracking approval');
  const updated = await api(endpoint + expected.id);
  assert.equal(updated.status, status);
  assert.equal(updated.changesUsed, 0);
  console.log('PASS', expected.command, updated.status);
  return updated;
}

try {
  const draft = await api(endpoint + 'proposals', {
    objective: title,
    permission: 'track',
    steps: ['wait ' + new Date(Date.now() + 7200000).toISOString()],
  });
  const started = await command(
    { id: draft.id, revision: draft.revision, command: 'start' },
    reject ? 'proposed' : 'monitoring',
  );
  if (reject) assert.equal(started.revision, draft.revision);
  const last = reject
    ? started
    : await command({ id: draft.id, revision: started.revision, command: 'pause' }, 'paused');
  await api(endpoint + draft.id + '/commands', {
    revision: last.revision,
    command: 'stop',
    requestId: randomUUID(),
  });
} finally {
  await db.destroy();
}
