import assert from 'node:assert/strict';
import knex from 'knex';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';

const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename, options: { readonly: true } },
  useNullAsDefault: true,
});
const model = 'openai/gpt-5.4-mini';
const path = root + '/continuity';
const title = 'Sky rehearsal';
const step = 'Check the star chart';

async function request(name: 'start_situation' | 'track_situation_update', accept: boolean, stale = false) {
  const before = await api(path);
  const creating = name === 'start_situation';
  const { items } = await api(root);
  assert.equal(items.length, 1);
  const item = items[0];
  const instructions = creating
    ? 'Create one new private goal titled "' + title + '" with just the manual step "' + step + '".'
    : 'Link this update to the active goal "' + title + '".';
  const { id: conversationId } = await api('/conversations', {
    title: 'Private situation approval',
    model,
    fresh: false,
    assistantId: null,
  });
  const { runId } = await api('/runs', {
    conversationId,
    model,
    tools: ['review_situations', 'list_insights', name].map((name) => ({ name })),
    content: [
      {
        type: 'text',
        text:
          'Keep an eye on my single observatory rehearsal commitment. ' +
          instructions +
          ' Get the current revisions using review_situations and list_insights, then submit ' +
          name +
          ' exactly once for approval. Do not start a watcher or create a reminder.',
      },
    ],
  });
  const runPath = '/runs/' + runId;
  const pending = await waitFor(async () => {
    const run = await api(runPath);
    assert(
      !['failed', 'completed', 'cancelled'].includes(run.status),
      'No approval requested: ' + run.status,
    );
    return db('run_approval_requests').where({ runId, status: 'pending' }).first('id', 'gatedToolCalls');
  }, 'situation approval');
  const calls = String(pending.gatedToolCalls);
  assert(calls.includes(name) && calls.includes(item.id) && calls.includes('itemRevision'));
  if (creating) assert(calls.includes(title) && calls.includes(step));
  else assert(calls.includes(before.goals[0].id));
  assert.equal((await api(path)).revision, before.revision);
  if (stale) {
    const changed = await api(root + '/preferences', { revision: before.revision, dailyLimit: 0 }, 'PATCH');
    assert.equal(changed.revision, before.revision + 1);
  }
  await api(runPath + '/approvals/' + pending.id + (accept ? '/approve' : '/reject'), {});
  await waitFor(async () => {
    const run = await api(runPath);
    assert.notEqual(run.statusDetail, 'waiting_for_recovery', 'No ambiguous actions are expected');
    assert.notEqual(run.status, 'failed');
    return ['completed', 'cancelled'].includes(run.status) ? true : undefined;
  }, 'approved run');
  const after = await api(path);
  if (stale) {
    assert.deepEqual(after.goals, before.goals);
    assert.equal(after.revision, before.revision + 1);
    const row = await db('runs').where({ id: runId }).first('status', 'statusDetail');
    assert.equal(row.status, 'completed');
    assert.notEqual(row.statusDetail, 'waiting_for_recovery');
    assert.equal((await db('run_approval_requests').where({ runId })).length, 1);
    console.log('PASS stale approval finishes with no write and no replay');
    return after;
  }
  if (!accept) {
    assert.deepEqual(after.goals, before.goals);
    assert.equal(after.revision, before.revision);
  } else {
    assert.equal(after.revision, before.revision + 1);
    assert.equal(after.goals.length, 1);
    assert.equal(after.goals[0].title, title);
    assert.equal(after.goals[0].steps[0].label, step);
    assert.equal(
      after.situations[0].links.find((l: { itemId: string }) => l.itemId === item.id)?.relationship,
      'confirmed',
    );
  }
  console.log('PASS', name, accept ? 'approved' : 'rejected');
  return after;
}

try {
  const settings = await api(root + '/preferences');
  assert.equal((await api(path)).goals.length, 0);
  await request('start_situation', false);
  const created = await request('start_situation', true);
  const goal = created.goals[0];
  const link = created.situations[0].links.find(
    (l: { relationship: string }) => l.relationship === 'confirmed',
  );
  const edit = { action: 'situation_link', id: goal.id, itemId: link.itemId };
  const excluded = await api(path, { ...edit, decision: 'exclude', revision: created.revision });
  await api(path, { ...edit, decision: 'restore', revision: excluded.revision });
  const tracked = await request('track_situation_update', true);
  const after = await api(path, { action: 'delete_goal', id: goal.id, revision: tracked.revision });
  assert.equal(after.goals.length, 0);
  assert.deepEqual(await api(root + '/preferences'), { ...settings, revision: after.revision });
  const stale = await request('start_situation', true, true);
  await api(root + '/preferences', { revision: stale.revision, dailyLimit: settings.dailyLimit }, 'PATCH');
} finally {
  await db.destroy();
}
