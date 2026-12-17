// Live provider exercise with a disposable owner. The source is a past timer by default.
// --package-release opts this isolated fixture into read-only, public npm verification.
// Use a new owner with delegation planning enabled. No proposal or permission is inferred from speech.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import knex from 'knex';
import { api, fixture, waitFor } from './DisposableInsightsOwner.mts';
import { VoiceSocketPeer } from '../voice/support/VoiceSocketPeer.js';
import { acceptanceVoiceModelId } from '../voice/support/AcceptanceLiveModel.js';
import { generateFixture, wavePcm } from '../voice/fixtures/SyntheticSpeech.js';

const route = '/me/activity/continuity';
const model = 'openai/gpt-5.4-mini';
const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename, options: { readonly: true } },
  useNullAsDefault: true,
});
const release = process.argv.includes('--package-release');
const source = release
  ? {
      title: 'Release check',
      objective: 'Check the Express release',
      step: 'npm express@5.0.1',
      kind: 'package',
      preview:
        'Use Get Briefing to find my Release Check routine, then use the routine tool to preview it for the NPM package express at version five point one point zero. Do not save it.',
      lookup:
        'Use find work to look up my completed Express release assignment. Include completed items and tell me the status.',
    }
  : {
      title: 'Solar timer',
      objective: 'Observe the solar clock',
      step: 'wait ' + new Date(Date.now() - 60000).toISOString(),
      kind: 'date',
      preview:
        'Use Get Briefing to find my Solar Timer routine, then use the routine tool to preview it with the date March twenty first, twenty twenty seven at ten in the morning UTC. Do not save it.',
      lookup:
        'Use find work to look up the completed solar clock assignment. Include completed items and tell me the status.',
    };

async function allowChecks() {
  const root = '/me/insights';
  const current = await api(root + '/preferences');
  await api(
    root + '/preferences',
    {
      revision: current.revision,
      enabled: true,
      shadow: false,
      investigate: true,
      categories: ['dependency'],
      sources: ['activity'],
      push: false,
      toast: false,
      voice: false,
      model: false,
    },
    'PATCH',
  );
  const settings = await api(root + '/continuity');
  await api(root + '/continuity', {
    revision: settings.revision,
    action: 'settings',
    backgroundInvestigations: true,
  });
}

async function prepare() {
  const before = await api(route);
  assert(before.planning, 'Enable delegation planning');
  if (before.routines.length) {
    assert.equal(before.routines.length, 1);
    assert.equal(before.routines[0].title, source.title);
    return before;
  }
  if (release) await allowChecks();
  const draft = await api('/me/delegations/proposals', {
    objective: source.objective,
    permission: 'track',
    steps: [source.step],
  });
  await api('/me/delegations', {
    proposalId: draft.id,
    revision: draft.revision,
    requestId: randomUUID(),
  });
  const a = await waitFor(async () => {
    const current = await api('/me/delegations/' + draft.id);
    return current.status === 'completed' ? current : undefined;
  }, 'source verification');
  assert.equal(a.steps[0].status, 'verified');
  console.log('PASS source', a.steps[0].label, a.steps[0].status);
  const state = await api(route, {
    action: 'routine',
    title: source.title,
    assignmentId: draft.id,
    assignmentRevision: a.revision,
    revision: before.revision,
  });
  assert.equal(state.routines[0].parameters[0].kind, source.kind);
  return state;
}

async function result(conversationId: string, fn: string) {
  const row = await db('tool_invocations')
    .where({ conversationId, functionName: fn, status: 'completed' })
    .orderBy('createdAt', 'desc')
    .first('displayResult');
  if (!row?.displayResult) return;
  const value = JSON.parse(row.displayResult).value;
  // A clarification is not a completed preview. Wait for a corrected, independently validated call.
  if (value?.resolution === 'invalid_input' || (fn === 'find_work' && value?.resolution === 'none')) return;
  return value;
}

async function call(names: string[], prompt: string) {
  const { id: conversationId } = await api('/conversations', {
    model,
    title: 'Routine test',
    fresh: false,
  });
  const path = join(fixture.directory, randomUUID() + '.wav');
  const peer = new VoiceSocketPeer({
    base: new URL(fixture.GAIA_INSIGHTS_FIXTURE_API).origin,
    token: fixture.GAIA_INSIGHTS_FIXTURE_TOKEN,
    conversationId,
    modelId: process.argv.includes('--azure-live') ? 'azure:gpt-live-1.1' : acceptanceVoiceModelId,
    transport: 'websocket',
    tools: names.map((name) => ({ name })),
    syntheticKeepalive: true,
    deadline: Date.now() + 120000,
  });
  try {
    await generateFixture(path, false, prompt);
    await peer.connect();
    const start = peer.events.length;
    await peer.speak(wavePcm(await readFile(path)));
    const output = await waitFor(() => result(conversationId, names.at(-1)!), names.at(-1)!);
    await peer.wait(() => peer.audioBytes > 12000, 'spoken response', 45000);
    await peer.waitForOutputQuiet(start);
    console.log('PASS voice tool', names.at(-1), peer.audioBytes, 'audio bytes');
    return output;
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
  const state = await prepare();
  const assignments = () => db('delegations').orderBy('id').select('id', 'revision', 'status');
  const original = await assignments();
  const preview = await call(['get_briefing', 'use_routine'], source.preview);
  assert.equal(preview.fromBriefing.routineId, state.routines[0].id);
  assert.equal(preview.permission, 'track');
  assert.equal(preview.changeLimit, 0);
  const value = preview.fromBriefing.inputs.p1;
  if (release) assert.equal(value, 'express@5.1.0');
  else assert.equal(Date.parse(value), Date.parse('2027-03-21T10:00:00Z'));
  assert.deepEqual(preview.steps, [(release ? 'npm ' : 'wait ') + value]);
  console.log('PASS review-only preview', preview.steps);
  const later = await call(['find_work'], source.lookup);
  assert.equal(later.resolution, 'matched');
  assert.equal(later.work.status, 'completed');
  assert.equal(later.work.id, preview.sourceId);
  const final = await api(route);
  assert.equal(final.revision, state.revision);
  assert.equal(final.routines[0].uses, state.routines[0].uses);
  assert.deepEqual(final.plan, state.plan);
  assert.deepEqual(await assignments(), original);
  console.log('PASS parameterized preview and independent call. No new assignment or draft.');
} finally {
  await db.destroy();
}
