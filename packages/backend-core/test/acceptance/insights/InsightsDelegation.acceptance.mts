// Use a separate Insights.local.mts instance. This spends one configured model request.
// Pass its unique GAIA_INSIGHTS_FIXTURE_FILE and run with --disposable-owner.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import knex, { type Knex } from 'knex';
import { z } from 'zod';
import { api, fixture, root, waitFor } from './DisposableInsightsOwner.mts';

async function seedFailedTask(db: Knex, userId: string, originConversationId: string, id: string) {
  const at = new Date();
  await db('task_definitions').insert({
    id,
    userId,
    originConversationId,
    status: 'failed',
    triggerType: 'schedule',
    executionMode: 'message',
    conversationRoutingPolicy: 'reply_to_origin',
    deliveryChannels: JSON.stringify([]),
    schedule: JSON.stringify({ timezone: 'UTC', dueAt: at.toISOString() }),
    payload: JSON.stringify({
      kind: 'message',
      content: [{ type: 'text', text: 'Synthetic acceptance failure' }],
    }),
    nextTriggerAt: at,
    createdAt: at,
    updatedAt: at,
  });
}

interface Item {
  id: string;
  kind: string;
  revision: number;
  classification: string;
  evidence: { conversationId?: string }[];
  actions: string[];
}

async function findFailure(source: string) {
  const { items } = (await api(root)) as { items: Item[] };
  return items.find(
    (item) => item.kind === 'failure' && item.evidence.some((e) => e.conversationId === source),
  );
}

async function verifyRun(db: Knex, owner: string, source: string, item: Item) {
  const resource = root + '/' + item.id;
  const action = 'delegate_checklist';
  const { revision } = item;
  const preview = await api(resource + '/actions/preview', { revision, action });
  assert.equal(preview.requiresApproval, true);
  assert.match(preview.description, /Fresh chat/);
  const before = await db('runs').where({ userId: owner }).pluck('id');
  const approved = { revision, previewId: preview.id };
  const receipt = await api(resource + '/actions', approved);
  assert.ok(receipt.runId && receipt.conversationId, 'Run admission returned ' + receipt.status);
  await api(resource + '/actions', approved, 'POST', 409);
  assert.notEqual(receipt.conversationId, source);

  const runPath = '/runs/' + receipt.runId;
  const run = await waitFor(async () => {
    const current = await api(runPath);
    if (['failed', 'cancelled', 'waiting_for_approval'].includes(current.status)) {
      throw new Error('Checklist Run ended in ' + current.status + ' (' + current.errorCode + ')');
    }
    return current.status === 'completed' ? current : undefined;
  }, 'Fresh checklist Run');

  assert.equal(run.conversationId, receipt.conversationId);
  const result = await api(runPath + '/result');
  assert.equal(result.message.role, 'assistant');
  const content = z
    .array(z.object({ type: z.literal('text'), text: z.string().min(1) }))
    .min(1)
    .safeParse(result.message.content);
  assert.ok(content.success, 'Expected a text-only model response.');
  const chat = await db('conversations').where({ id: receipt.conversationId, userId: owner }).first();
  assert.equal(Boolean(chat.fresh), true);
  assert.ok(!chat.projectId && !chat.assistantId);
  assert.equal(JSON.parse(chat.delegation).enabled, false);
  const after = await db('runs').where({ userId: owner }).pluck('id');
  assert.deepEqual(
    after.filter((id) => !before.includes(id)),
    [receipt.runId],
  );
  const execution = { userId: owner, runId: receipt.runId };
  const usage = await db('subagent_model_requests').where(execution).first('requestCount');
  assert.equal(usage?.requestCount, 1);
  assert.deepEqual(await db('run_approval_requests').where(execution).pluck('id'), []);
  assert.deepEqual(await db('tool_invocations').where({ runId: receipt.runId }).pluck('id'), []);
  assert.deepEqual(await db('runs').where({ parentRunId: receipt.runId }).pluck('id'), []);
  const { activity } = await api(resource);
  assert.equal(activity.filter((entry: { runId?: string }) => entry.runId === receipt.runId).length, 1);
}

async function runIsolatedCheck(db: Knex) {
  const status = await api(root + '/status');
  assert.ok(status.running && status.modelEnabled && status.actionsEnabled && !status.shadow);
  const settings = await api(root + '/preferences');
  assert.ok(
    settings.enabled && settings.sources.includes('activity') && settings.investigate && !settings.model,
  );

  const owner = await db('users').where({ email: fixture.email }).first('id');
  assert.ok(owner?.id);
  const source = await api('/conversations', {
    title: 'Synthetic failed schedule',
    model: process.env.GAIA_MEMORY_ACCEPTANCE_MODEL ?? 'openai/gpt-5.4-mini',
    fresh: false,
  });
  // The new conversation created by this bearer token must appear in this exact test database.
  assert.ok(await db('conversations').where({ id: source.id, userId: owner.id }).first('id'));
  const key = randomUUID();
  let revision: number | undefined;
  try {
    await seedFailedTask(db, owner.id, source.id, key);
    const blocked = await waitFor(() => findFailure(source.id), 'verified failure');
    assert.equal(blocked.classification, 'verified');
    assert.ok(!blocked.actions.includes('delegate_checklist'));
    const changed = await api(root + '/preferences', { revision: settings.revision, model: true }, 'PATCH');
    revision = changed.revision;

    const enabled = await waitFor(async () => {
      const current = await findFailure(source.id);
      return current?.actions.includes('delegate_checklist') ? current : undefined;
    }, 'opted-in delegation');
    await verifyRun(db, owner.id, source.id, enabled);
    console.log(
      'PASS • verified failure, explicit model opt-in, one approved Fresh Run, text result, no tools or child Runs, duplicate rejected',
    );
  } finally {
    await db('task_definitions').where({ id: key, userId: owner.id }).delete();
    if (revision !== undefined) await api(root + '/preferences', { revision, model: false }, 'PATCH');
  }
}

const db = knex({
  client: 'better-sqlite3',
  connection: { filename: fixture.filename },
  useNullAsDefault: true,
});
try {
  await runIsolatedCheck(db);
} finally {
  await db.destroy();
}
