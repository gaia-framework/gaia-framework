// Isolated Insights.local.mts only. Up to two model requests per Run.
// All approvals below are for controlled owner data and local resources only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import knex from 'knex';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';

const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename },
  useNullAsDefault: true,
});
const operations = {
  create_workflow_draft: {
    kind: 'workflow_draft',
    quote: 'I checked the synthetic test counters.',
    table: 'workflows',
  },
  create_reminder: {
    kind: 'reminder',
    quote: 'I will check the fern collection tomorrow at 5 PM.',
    table: 'task_definitions',
  },
  create_watcher: {
    kind: 'watcher',
    quote: 'I will review the library inventory tomorrow.',
    table: 'watchers',
  },
};
type Action = keyof typeof operations;
interface Card {
  id: string;
  revision: number;
  actions: string[];
  confirmedDueAt?: string;
  evidence: { conversationId?: string }[];
}

async function seed(userId: string, action: Action) {
  const { quote } = operations[action];
  const procedural = action === 'create_workflow_draft';
  const verification = procedural ? 'I verified the test counters matched the fixture.' : '';
  const text = quote + ' ' + verification;
  const { id: conversationId } = await api('/conversations', {
    title: 'Isolated automation fixture',
    model: process.env.GAIA_MEMORY_ACCEPTANCE_MODEL ?? 'openai/gpt-5.4-mini',
    fresh: false,
  });
  assert.ok(await db('conversations').where({ id: conversationId, userId, fresh: false }).first('id'));
  const messageId = randomUUID(),
    memoryId = randomUUID(),
    now = Date.now();
  await db.transaction(async (tx) => {
    await tx('messages').insert({
      id: messageId,
      conversationId,
      role: 'user',
      timestamp: new Date(now),
      content: JSON.stringify([{ type: 'text', text }]),
    });
    await tx('memory_sources').insert({
      messageId,
      conversationId,
      userId,
      contentHash: createHash('sha256').update(text).digest('hex'),
      observedAt: now,
    });
    await tx('learned_memories').insert({
      id: memoryId,
      messageId,
      kind: procedural ? 'procedural' : 'prospective',
      state: procedural ? 'verified' : 'open',
      quote,
      verification,
      recordedAt: now,
    });
  });
  return { conversationId, memoryId };
}

async function changeInNewChat(
  userId: string,
  previousId: string,
  text: string,
  state: 'open' | 'cancelled',
) {
  const model = process.env.GAIA_MEMORY_ACCEPTANCE_MODEL ?? 'openai/gpt-5.4-mini';
  const { id: conversationId } = await api('/conversations', {
    title: 'Change a prior commitment',
    model,
    fresh: false,
  });
  const { runId } = await api('/runs', {
    model,
    conversationId,
    content: [{ type: 'text', text }],
    tools: [],
  });
  await waitFor(async () => {
    const run = await api('/runs/' + runId);
    assert.ok(!['failed', 'cancelled'].includes(run.status), 'Expected a normal conversation');
    return run.status === 'completed' ? true : undefined;
  }, 'commitment update');
  const next = await waitFor(
    async () =>
      db('learned_memories as l')
        .join('memory_sources as s', 'l.messageId', 's.messageId')
        .where({ 's.userId': userId, 's.conversationId': conversationId, 'l.previousId': previousId })
        .first('l.id', 'l.state'),
    'cross-chat memory update',
  );
  assert.equal(next.state, state);
  const title =
    state === 'cancelled'
      ? 'Check a reminder for a cancelled commitment'
      : 'Check a reminder after a schedule change';
  await waitFor(async () => {
    const { items } = await api(root);
    return items.find(
      (item: Card & { title: string }) =>
        item.title === title && item.evidence.some((ref) => ref.conversationId === conversationId),
    );
  }, 'reminder review after ' + state);
  return next.id;
}

async function check(userId: string, action: Action, reject = false) {
  const { conversationId, memoryId } = await seed(userId, action);
  const item = await waitFor<Card>(async () => {
    const { items } = (await api(root)) as { items: Card[] };
    return items.find((card) => card.evidence.some((ref) => ref.conversationId === conversationId));
  }, action + ' inbox');
  assert.ok(item.actions.includes(action), 'Missing ' + action + ' among ' + item.actions.join(', '));
  const endpoint = root + '/' + item.id + '/actions';
  const { revision } = item;
  const preview = await api(endpoint + '/preview', {
    revision,
    action,
    ...(action === 'create_reminder' && { reminderTiming: 'before_15m' }),
  });
  assert.equal(preview.requiresApproval, true);
  assert.ok(preview.description.includes(memoryId));
  const request = { previewId: preview.id, revision };
  const result = await api(endpoint, request);
  assert.equal(result.status, 'review_requested');
  await api(endpoint, request, 'POST', 409);
  const { runId } = result;
  const runPath = '/runs/' + runId;
  const approval = await waitFor(async () => {
    const run = await api(runPath);
    if (['failed', 'cancelled', 'completed'].includes(run.status))
      throw new Error('Expected approval, Run ended ' + run.status + ' ' + run.errorCode);
    const row = await db('run_approval_requests')
      .where({ userId, runId, status: 'pending' })
      .first('id', 'gatedToolCalls');
    return row;
  }, action + ' approval');
  const pending = await api(root + '/' + item.id);
  assert.ok(!pending.actions.includes(action), 'A review must block a second Run for the same memory.');
  const calls = String(approval.gatedToolCalls);
  assert.ok(
    calls.includes('apply_insight_automation') && calls.includes(memoryId),
    'Approval must show the frozen memory link',
  );
  assert.equal((await db('memory_actions').where({ memoryId })).length, 0);
  const withdraw = process.argv.includes('--withdraw');
  if (withdraw) await api(root + '/' + item.id + '/feedback', { revision, action: 'dismiss' });
  const decision = reject ? 'reject' : 'approve';
  await api(runPath + '/approvals/' + approval.id + '/' + decision, {});
  const outcome = await waitFor(async () => {
    const run = await api(runPath);
    if (run.status === 'failed') throw new Error('Run failed ' + run.errorCode);
    return ['cancelled', 'completed'].includes(run.status) ? run.status : undefined;
  }, 'terminal Run');
  const links = await db('memory_actions').where({ memoryId });
  if (withdraw) {
    assert.equal(outcome, 'completed', 'Withdrawing a suggestion must be a clean refusal.');
    assert.equal(links.length, 0, 'A dismissed item must not create an automation after approval.');
    return;
  }
  if (reject) {
    assert.equal(links.length, 0);
    const current = await api(root + '/' + item.id);
    assert.ok(current.actions.includes(action));
    assert.ok(
      current.activity.some(
        (event: { runId: string; status: string }) =>
          event.runId === runId && ['not_created', 'cancelled'].includes(event.status),
      ),
    );
    return;
  }
  assert.equal(links.length, 1);
  assert.equal(links[0].kind, operations[action].kind);
  assert.equal(links[0].status, 'created');
  const resource = await db(operations[action].table).where({ id: links[0].resourceId, userId }).first();
  assert.ok(resource);
  if (action === 'create_workflow_draft') {
    assert.ok(resource.draft);
    assert.equal(resource.publishedVersion, null);
  }
  if (action === 'create_reminder') {
    assert.equal(resource.executionMode, 'message');
    assert.ok(item.confirmedDueAt);
    const schedule =
      typeof resource.schedule === 'string' ? JSON.parse(resource.schedule) : resource.schedule;
    assert.equal(Date.parse(schedule.dueAt), Date.parse(item.confirmedDueAt) - 900000);
    if (process.argv.includes('--reschedule')) {
      const moved = await changeInNewChat(
        userId,
        memoryId,
        'I rescheduled checking the fern collection to tomorrow at 6 PM.',
        'open',
      );
      const cancelled = await changeInNewChat(
        userId,
        moved,
        'I cancelled checking the fern collection.',
        'cancelled',
      );
      const linked = await db('memory_actions').where({ memoryId: cancelled, kind: 'reminder' });
      assert.deepEqual(
        linked.map((row) => row.resourceId),
        [resource.id],
      );
      const tasks = await db('task_definitions').where({ userId });
      assert.equal(tasks.length, 1);
      assert.deepEqual(tasks[0].schedule, resource.schedule);
      assert.equal(tasks[0].status, 'active');
      console.log(
        'PASS • reschedule and cancellation in separate chats surfaced the unchanged approved task for review',
      );
    }
  }
  if (action === 'create_watcher') assert.equal(resource.status, 'active');
  assert.equal(
    (await db('insight_initiative_receipts').where({ userId, runId, status: 'created' })).length,
    1,
  );
}

async function exercise() {
  const user = await db('users').where({ email: fixture.email }).first('id');
  assert.ok(user?.id);
  const prefs = await api(root + '/preferences');
  assert.ok(prefs.enabled && prefs.investigate && prefs.sources.includes('learned') && !prefs.model);
  const enabled = await api(root + '/preferences', { revision: prefs.revision, model: true }, 'PATCH');
  try {
    for (const action of Object.keys(operations) as Action[]) {
      if (process.argv.includes('--single') && !process.argv.includes(action)) continue;
      // Advance only the per-request cooldown. The daily reservation count remains in force.
      await db('insight_reservations')
        .where({ userId: user.id })
        .whereLike('bucket', 'model:%')
        .update({ at: Date.now() - 61000 });
      await check(user.id, action, process.argv.includes('--reject'));
      console.log('PASS • ' + action + ' through a real owner Run and mandatory approval');
    }
  } finally {
    await api(root + '/preferences', { revision: enabled.revision, model: false }, 'PATCH');
  }
}
try {
  await exercise();
} finally {
  await db.destroy();
}
