import assert from 'node:assert/strict';
import knex from 'knex';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';

const model = 'openai/gpt-5.4-mini';
const path = root + '/preferences';
const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename, options: { readonly: true } },
  useNullAsDefault: true,
});

async function toggle(clarifyDates: boolean) {
  const { revision } = await api(path);
  const saved = await api(path, { revision, clarifyDates }, 'PATCH');
  assert.equal(saved.clarifyDates, clarifyDates);
}

async function say(conversationId: string, text: string) {
  const { runId } = await api('/runs', {
    model,
    conversationId,
    content: [{ type: 'text', text }],
    tools: [],
  });
  assert.ok(runId);
  await waitFor(async () => {
    const r = await api('/runs/' + runId);
    const status = r.status ?? r.run?.status;
    assert.ok(!['failed', 'cancelled'].includes(status), 'Expected normal chat completion');
    return status === 'completed' ? true : undefined;
  }, 'a reply');
  const reply = await db('messages')
    .where({ conversationId, role: 'assistant' })
    .orderBy('sequence', 'desc')
    .first('content');
  return JSON.parse(reply.content)
    .filter((part: { type: string }) => part.type === 'text')
    .map((part: { text: string }) => part.text)
    .join('')
    .trim();
}

async function findItem(id: string) {
  const { items } = await api(root);
  return items.find(
    (item: { kind: string; evidence: { conversationId: string }[] }) =>
      item.kind === 'commitment' && item.evidence.some((e) => e.conversationId === id),
  );
}

async function verify() {
  const settings = await api(path);
  assert.ok(settings.enabled && !settings.paused && settings.sources.includes('learned'));
  assert.equal(settings.timeZone, 'UTC');
  await toggle(true);
  const { id } = await api('/conversations', { title: 'Synthetic date clarification', model, fresh: false });
  const statement = 'I will send the observatory report at 5 PM.';
  const answer = 'Tomorrow.';
  const question = await say(id, statement);
  assert.match(question, /^Which day do you mean\?$/i);
  assert.equal(await findItem(id), undefined);
  console.log('PASS clarification question without a guessed date');
  await say(id, answer);
  await api('/memories/organize', { projectId: null });
  const item = await waitFor(() => findItem(id), 'a grounded commitment');
  const owner = await db('messages')
    .where({ conversationId: id, role: 'user' })
    .orderBy('sequence')
    .select('id');
  assert.deepEqual(
    item.evidence.map((e: { messageId: string }) => e.messageId),
    owner.map((m) => m.id),
  );
  assert.deepEqual(
    item.evidence.map((e: { excerpt: string }) => e.excerpt),
    [statement, answer],
  );
  const due = new Date(item.evidence[1].observedAt);
  due.setUTCDate(due.getUTCDate() + 1);
  due.setUTCHours(17, 0, 0, 0);
  assert.equal(item.expiresAt, due.toISOString());
  assert.equal(await db('learned_memories').where({ messageId: owner[1].id }).first('id'), undefined);
  console.log('PASS two separate owner messages with the confirmed date and time');
  await toggle(false);
  await waitFor(async () => !(await findItem(id)) || undefined, 'withdrawal');
  await toggle(true);
  assert.equal(await findItem(id), undefined);
  console.log('PASS withdrawal and re-enabling without reuse');
  const fresh = await api('/conversations', { title: 'Fresh date exclusion', model, fresh: true });
  await say(fresh.id, 'I will send the calibration sheet at 6 PM.');
  await say(fresh.id, answer);
  assert.equal(await findItem(fresh.id), undefined);
  assert.equal((await db('memory_sources').where({ conversationId: fresh.id })).length, 0);
  console.log('PASS Fresh turns did not become memory sources or insights');
}

try {
  await verify();
} finally {
  try {
    await toggle(false);
  } finally {
    await db.destroy();
  }
}
