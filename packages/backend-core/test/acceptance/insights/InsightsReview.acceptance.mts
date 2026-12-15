// Requires Insights.local.mts --semantic and a disposable loopback fixture.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import knex from 'knex';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';

const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename },
  useNullAsDefault: true,
});
const tag = randomUUID()
  .slice(0, 8)
  .replace(/\d/g, (d) => String.fromCharCode(103 + Number(d)));
const created: string[] = [];
const model = 'openai/gpt-5.4-mini';
const preferences = () => api(root + '/preferences');
const settings = await preferences();

async function remember(memory: string, daysAgo = 0) {
  await api('/memories', { memory });
  const row = await db('memories').where({ content: memory }).first('id');
  assert.ok(row);
  created.push(row.id);
  if (daysAgo)
    await db('memories')
      .where({ id: row.id })
      .update({ createdAt: Date.now() - daysAgo * 86400_000 });
}

async function history() {
  await remember('I will review vintage negatives ' + tag + '.', 4);
  await remember('I will return archive negatives ' + tag + '.', 5);
  const input = { revision: settings.revision };
  const review = await api(root + '/history/preview', input);
  const choices = review.items.filter((c: { summary: string }) => c.summary.includes(tag));
  assert.equal(choices.length, 2);
  const approval = { ...input, previewId: review.previewId, ids: [choices[0].id] };
  await api(root + '/history/import', { ...approval, ids: ['a'.repeat(64)] }, 'POST', 409);
  assert.equal((await api(root + '/history/import', approval)).imported, 1);
  await api(root + '/history/import', approval, 'POST', 409);
  const matching = async (suffix = '') =>
    (await api(root + suffix)).items.filter((c: { summary: string }) => c.summary.includes(tag));
  const cards = await waitFor(async () => {
    const rows = await matching();
    return rows.length ? rows : undefined;
  }, 'inbox import');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].summary, choices[0].summary);
  assert.deepEqual(cards[0].actions, []);
  assert.equal(cards[0].urgent, false);
  assert.equal((await matching('/briefing')).length, 0);
  assert.equal((await db('insight_imports').where('id', choices[0].id)).length, 1);
  console.log('PASS historical selection, tamper, replay, inbox only, no actions');
}

async function investigate(semantic: boolean, summary: string) {
  const { revision } = await preferences();
  await api(root + '/preferences', { revision, semantic }, 'PATCH');
  const match = (await waitFor(
    async () => (await api(root)).items.find((x: { summary: string }) => x.summary === summary),
    'review item',
  )) as { id: string; revision: number };
  const url = root + '/' + match.id + '/actions';
  const preview = await api(url + '/preview', { action: 'investigate', revision: match.revision });
  assert.equal(/embedding provider/.test(preview.description), semantic);
  const result = await api(url, { previewId: preview.id, revision: match.revision });
  return result.summary as string;
}

async function semanticReview() {
  const title = 'Synthetic marine research ' + tag;
  const chat = await api('/conversations', { title, model });
  const text =
    'Scuba gear inspection checklist: examine diving tanks, regulators and buoyancy vests. Record ' +
    tag +
    '. Reply only OK.';
  const run = await api('/runs', {
    conversationId: chat.id,
    model,
    content: [{ type: 'text', text }],
    tools: [],
  });
  await waitFor(async () => {
    const status = await api('/runs/' + run.runId);
    return (status.status ?? status.run?.status) === 'completed' ? true : undefined;
  }, 'chat completion');
  await waitFor(
    () =>
      db('conversation_recall_index_state')
        .where({ conversationId: chat.id })
        .whereNotNull('activeSemanticRevision')
        .first(),
    'active embedding',
  );
  const summary = 'I will inspect underwater breathing equipment tomorrow.';
  await remember(summary);
  const baseline = await investigate(false, summary);
  assert.doesNotMatch(baseline, /buoyancy vests/);
  const before = await api(root + '/diagnostics');
  const hybrid = await investigate(true, summary);
  assert.ok(hybrid.includes(tag));
  const after = await api(root + '/diagnostics');
  assert.equal(after.modelRequests, before.modelRequests + 1);
  await waitFor(async () => {
    const events = await api(root + '/diagnostics');
    return events.sources.some(
      (s: { source: string; status: string }) => s.source === 'memory' && s.status === 'ok',
    )
      ? true
      : undefined;
  }, 'source diagnostics after the new settings revision');
  await api('/conversations/' + chat.id, { fresh: true }, 'PUT');
  assert.ok(!(await investigate(true, summary)).includes(tag));
  console.log('PASS live paraphrase, off/on, confirmed model budget, diagnostics and Fresh withdrawal');
}
try {
  await history();
  await semanticReview();
} finally {
  for (const id of created) await api('/memories/' + id, {}, 'DELETE');
  const { revision } = await preferences();
  await api(root + '/preferences', { revision, semantic: settings.semantic ?? false }, 'PATCH');
  await db.destroy();
}
