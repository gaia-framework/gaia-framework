import { saveUsagePostgresEvidence } from '../support/diagnostics/SubagentUsagePostgresEvidence.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { up as teamsUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261223000100_agent_teams.js';
import { up as waitSelectionUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261223000200_subagent_wait_selection.js';
import { up as inspectionUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20261222000100_conversation_inspection.js';
import { up as usageUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261025000100_add_subagent_usage_ledger.js';
import { KnexSubagentProgressRepository } from '../../../../src/core/infrastructure/persistence/repositories/subagents/KnexSubagentProgressRepository.js';
import { up as namesUp, down as namesDown } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261023000100_add_subagent_names.js';
import { up as progressUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261022000200_add_subagent_progress.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import { startSubagentDistributedResources } from '../support/backend/SubagentDistributedResources.ts';
import { KnexSubagentRepository } from '../../../../src/core/infrastructure/persistence/repositories/subagents/KnexSubagentRepository.js';
import { up as retainedUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261021000200_add_retained_subagents.js';
import { up as subagentsUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261020000100_create_subagents.js';
import { up as schedulingUp, down as schedulingDown } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261021000100_add_subagent_scheduling.js';
import type { SubagentDispatchLease } from '../../../../src/core/domain/ports/repositories/subagents/SubagentRepository.js';

describe('Shared PostgreSQL subagent capacity claims', function() {
  this.timeout(120_000);
  let resources: Awaited<ReturnType<typeof startSubagentDistributedResources>>;
  let database: Knex;
  let connections: Knex[] = [];
  let qualificationFailed = false;
  const evidenceDirectory = process.env.GAIA_USAGE_LEDGER_EVIDENCE_DIR ?? join(tmpdir(), `gaia-usage-postgres-${randomUUID()}`);
  const users = Array.from({ length: 5 }, () => randomUUID());
  const now = new Date();
  const policy = { maxConcurrent: 10, maxConcurrentPerUser: 3, userLimits: { [users[0]]: 2 } };

  before(async function() {
    if (process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED !== 'true') this.skip();

    resources = await startSubagentDistributedResources();
    const env = resources.environment;
    const options: Knex.Config = {
      client: 'pg',
      connection: {
        host: env.POSTGRES_DATABASE_URL,
        port: Number(env.POSTGRES_PORT),
        user: env.POSTGRES_USER,
        password: env.POSTGRES_PASSWORD,
        database: env.POSTGRES_DATABASE_NAME
      },
      pool: { min: 0, max: 1 }
    };

    database = createKnex(options);
    connections = Array.from({ length: 8 }, () => createKnex(options));
    await createCanonicalTables(database);
    await subagentsUp(database);
    await schedulingUp(database);
    await retainedUp(database);
    await progressUp(database);
    await namesUp(database);
    await usageUp(database);
    await inspectionUp(database);
    await teamsUp(database);
    await waitSelectionUp(database);

    for (const userId of users) {
      await database('users').insert({ id: userId });

      for (let root = 0; root < 2; root++) {
        const rootRunId = randomUUID();

        await database('runs').insert({ id: rootRunId, userId, status: 'running', createdAt: now, updatedAt: now });

        for (let child = 0; child < 5; child++) {
          const id = randomUUID();
          const runId = randomUUID();

          await new KnexSubagentRepository(database).create({
            id,
            name: 'Scheduling checker',
            userId,
            parentRunId: rootRunId,
            rootRunId,
            conversationId: randomUUID(),
            configuration: { model: 'fixture/model', tools: [], instructions: 'Task' },
            lifecycle: 'open',
            revision: 1,
            createdAt: now,
            updatedAt: now
          },
            {
              userId,
              subagentId: id,
              runId,
              content: [{ type: 'text', text: 'Task' }],
              idempotencyKey: id,
              requestHash: id,
              now
            }, { maxConcurrent: 5, maxTotal: 5, maxDepth: 1 });
        }
      }
    }
  });

  afterEach(function() {
    if (this.currentTest?.state === 'failed') qualificationFailed = true;
  });

  after(async () => {
    await Promise.all(connections.map(connection => connection.destroy()));
    await database?.destroy();

    if (resources) {
      // Preserve failures before exact owned cleanup; if evidence capture fails,
      // retain the disposable containers so the database is still recoverable.
      await saveUsagePostgresEvidence(evidenceDirectory, resources.ownership, qualificationFailed);
      console.info('Usage PostgreSQL evidence:', evidenceDirectory);
      await resources.close();
    }
  });

  it('settles shared usage once across independent PostgreSQL connections, retries and cancellation', async () => {
    const owner = randomUUID();
    const rootRunId = randomUUID();

    await database('users').insert({ id: owner });
    await database('runs').insert({ id: rootRunId, userId: owner, status: 'running', createdAt: now, updatedAt: now });

    try {
      const repositories = connections.map(connection => new KnexSubagentRepository(connection));
      const request = {
        requestId: 'one-attempt',
        maxRequests: 4,
        maxReservedInputTokens: 100,
        maxReservedOutputTokens: 100,
        inputTokens: 60,
        outputTokens: 60,
        now
      };
      const tokens = await Promise.all(repositories.map(repository => repository.reserveModelRequest(owner, rootRunId, request)));

      assert.equal(new Set(tokens).size, 1);
      await database('runs').where({ id: rootRunId }).update({ status: 'cancelled', cancelRequestedAt: now });
      await Promise.all(repositories.map(repository => repository.settleModelRequest(owner, rootRunId, tokens[0], { inputTokens: 10, outputTokens: 12 })));
      const state = await repositories[0].getExecutionBudget(owner, rootRunId);

      assert.equal(state?.modelRequestCount, 1);
      assert.equal(state?.reservedInputTokens, 10);
      assert.equal(state?.reservedOutputTokens, 12);
      assert.equal(state?.unknownCostRequests, 1);
      assert.equal(state?.unresolvedCostRequests, 1);
      assert.equal((await database('subagent_usage_reservations').where({ rootRunId })).length, 1);
    } finally {
      await database('users').where({ id: owner }).delete();
      await database('runs').where({ id: rootRunId }).delete();
    }
  });

  it('backfills existing PostgreSQL worker identities without dropping admissions or conversations', async () => {
    const before = await database('subagents').first();
    const admissions = await database('subagent_admissions').count('* as count').first();

    await namesDown(database);
    await namesUp(database);

    const after = await new KnexSubagentRepository(database).get(before.userId, before.id);

    assert.equal(after?.name, `Subagent ${String(before.id).slice(0, 8)}`);
    assert.equal(after?.conversationId, before.conversationId);
    assert.deepEqual((await database('subagent_admissions').count('* as count').first())?.count, admissions?.count);
  });

  it('serializes concurrent independent dispatchers, preserves fair turns, and releases reservations exactly once', async () => {
    const repositories = connections.map(connection => new KnexSubagentRepository(connection));
    const first = await claimBatch(repositories);

    assert.equal(first.length, 10);
    assert.equal(new Set(first.map(lease => lease.admission.runId)).size, 10);
    assert.deepEqual(users.map(user => first.filter(lease => lease.subagent.userId === user).length), [2, 2, 2, 2, 2]);
    assert.equal((await claimBatch(repositories)).length, 0);

    // Approval-idle Runs retain their dispatched reservation; canonical terminal reconciliation releases it.
    await database('runs').whereIn('id', first.map(lease => lease.admission.runId))
      .update({ status: 'running', statusDetail: 'waiting_for_approval' });
    await Promise.all(first.map((lease, index) => repositories[index % repositories.length].markRunning(lease, now)));
    assert.equal((await claimBatch(repositories)).length, 0);

    await database('runs').whereIn('id', first.map(lease => lease.admission.runId)).update({ status: 'completed' });
    await Promise.all(repositories.map(repository => repository.reconcileTerminalAdmissions(now, 100)));
    assert.equal(Number((await database('subagent_roots').sum({ active: 'activeCount' }).first())?.active), 0);
    const replacement = await claimBatch(repositories.map((_, index) => new KnexSubagentRepository(connections[index])));

    assert.equal(replacement.length, 10);
    assert(!replacement.some(lease => first.some(previous => previous.admission.runId === lease.admission.runId)));
    assert.equal(Number((await database('subagent_roots').sum({ active: 'activeCount' }).first())?.active), 10);

    // A lower operator cap drains existing work without preemption or further admissions.
    const lowered = { ...policy, maxConcurrent: 1 };

    assert.equal(await repositories[0].claimNextDispatch(randomUUID(), now, 60_000, lowered), undefined);
    await Promise.all(replacement.map((lease, index) => repositories[index % repositories.length]
      .settleRun(lease.subagent.userId, lease.admission.runId, now)));
    assert.equal(Number((await database('subagent_roots').sum({ active: 'activeCount' }).first())?.active), 0);
    assert(await repositories[0].claimNextDispatch(randomUUID(), now, 60_000, lowered));

    await schedulingDown(database);
    assert.equal(await database.schema.hasTable('runs'), true);
    await schedulingUp(database);
    assert.equal((await database('subagent_scheduler').first()).revision, '0');
  });

  it('retains a worker across parent Runs with current-root budget reservations, FIFO, cancellation and ownership boundaries', async () => {
    const repository = new KnexSubagentRepository(database);
    const userId = users[0];
    const parentConversationId = randomUUID();
    const parentIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];

    await database('runs').insert(parentIds.map((id, index) => ({
      id,
      userId,
      conversationId: index === 3 ? randomUUID() : parentConversationId,
      status: 'running',
      createdAt: now,
      updatedAt: now
    })));
    const id = randomUUID();
    const childRunIds = [randomUUID(), randomUUID(), randomUUID()];
    const limits = { maxTotal: 1, maxConcurrent: 1, maxDepth: 1, maxAdmissions: 2 };
    const input = (index: number, parentIndex = index) => ({
      userId,
      subagentId: id,
      runId: childRunIds[index],
      parentRunId: parentIds[parentIndex],
      rootRunId: parentIds[parentIndex],
      content: [{ type: 'text' as const, text: `Assignment ${index}` }],
      idempotencyKey: childRunIds[index],
      requestHash: childRunIds[index],
      limits,
      now
    });

    await repository.create({
      id,
      name: 'Scheduling checker',
      userId,
      parentRunId: parentIds[0],
      rootRunId: parentIds[0],
      parentConversationId,
      conversationId: randomUUID(),
      configuration: { model: 'fixture/model', tools: [], instructions: 'Task' },
      lifecycle: 'open',
      revision: 1,
      createdAt: now,
      updatedAt: now
    }, input(0), limits);
    const original = (await repository.claimDispatch(id, randomUUID(), now, 60000))!;

    await database('runs').where({ id: childRunIds[0] }).update({ status: 'completed' });
    await repository.settleRun(userId, childRunIds[0], now);
    await database('runs').where({ id: parentIds[0] }).update({ status: 'completed' });
    const authorized = { model: 'fresh/model', tools: [{ name: 'read' }], instructions: 'Current permission' };

    await repository.admit({ ...input(1), configuration: authorized });
    await repository.admit({ ...input(2, 1), configuration: authorized });
    const lease = (await new KnexSubagentRepository(connections[0]).claimDispatch(id, randomUUID(), now, 60000))!;

    assert.equal(lease.admission.runId, childRunIds[1]);
    assert.equal(lease.admission.parentRunId, parentIds[1]);
    assert.deepEqual(lease.admission.configuration, authorized);
    assert.equal(lease.subagent.parentRunId, parentIds[0]);
    assert.equal(original.subagent.parentConversationId, parentConversationId);
    assert.equal(await repository.claimDispatch(id, randomUUID(), now, 60000), undefined);

    for (const parentRunId of parentIds.slice(0, 2))
      assert.equal((await repository.list({ userId, parentRunId, limit: 100 })).items[0].id, id);

    assert.equal((await repository.listAdmissions(userId, id, parentIds[1])).length, 2);
    assert.equal(Number((await database('subagent_roots').where({ rootRunId: parentIds[0] }).first()).activeCount), 0);
    assert.equal(Number((await database('subagent_roots').where({ rootRunId: parentIds[1] }).first()).activeCount), 1);
    await assert.rejects(repository.admit({ ...input(2, 3), runId: randomUUID(), idempotencyKey: randomUUID() }), { code: 'not_found' });
    await database('runs').where({ id: parentIds[1] }).update({ status: 'cancelled' });
    assert((await repository.listAdmissionsForClosedParents(100)).some(item => item.runId === childRunIds[1]));

    for (const runId of childRunIds.slice(1)) {
      await database('runs').where({ id: runId }).update({ status: 'cancelled' });
      await repository.settleRun(userId, runId, now);
    }

    assert.equal((await repository.get(userId, id))?.lifecycle, 'open');
    assert.equal(Number((await database('subagent_roots').where({ rootRunId: parentIds[1] }).first()).activeCount), 0);
    await repository.admit({ ...input(2, 2), runId: randomUUID(), idempotencyKey: randomUUID() });
    await repository.close(userId, id, now);
    await assert.rejects(repository.admit({ ...input(2, 2), runId: randomUUID(), idempotencyKey: randomUUID() }), { code: 'closed' });
  });

  it('durably routes progress to the current parent, wakes only its selected children and replays delivery across connections', async () => {
    const repository = new KnexSubagentRepository(database);
    const reports = new KnexSubagentProgressRepository(database);
    const otherReports = new KnexSubagentProgressRepository(connections[0]);
    const userId = users[3];
    const parentRunId = randomUUID();
    const originRunId = randomUUID();
    const parentConversationId = randomUUID();

    await database('runs').insert([parentRunId, originRunId].map(id => ({
      id,
      userId,
      conversationId: parentConversationId,
      status: 'running',
      createdAt: now,
      updatedAt: now
    })));
    const ids = [randomUUID(), randomUUID()];
    const childIds = [randomUUID(), randomUUID()];

    for (const [index, id] of ids.entries()) {
      const origin = index === 0 ? originRunId : parentRunId;

      await repository.create({
        id,
        name: 'Scheduling checker',
        userId,
        parentRunId: origin,
        rootRunId: origin,
        parentConversationId,
        conversationId: randomUUID(),
        configuration: { model: 'fixture/model', tools: [], instructions: 'Task' },
        lifecycle: 'open',
        revision: 1,
        createdAt: now,
        updatedAt: now
      }, {
        userId,
        subagentId: id,
        runId: childIds[index],
        content: [{ type: 'text', text: 'Task' }],
        idempotencyKey: id,
        requestHash: id,
        now,
      });
    }

    await database('runs').where({ id: childIds[0] }).update({ status: 'completed' });
    await repository.settleRun(userId, childIds[0], now);
    await database('runs').where({ id: originRunId }).update({ status: 'completed' });
    const currentChild = randomUUID();

    await repository.admit({
      userId,
      subagentId: ids[0],
      runId: currentChild,
      parentRunId,
      rootRunId: parentRunId,
      content: [{ type: 'text', text: 'Retained assignment' }],
      idempotencyKey: currentChild,
      requestHash: currentChild,
      now
    });
    await repository.parkWait({ userId, parentRunId, childRunIds: [currentChild], createdAt: now });
    const ready = async () => (await repository.listReadyWaits(now, 100)).some(wait => wait.parentRunId === parentRunId);
    const limits = { minIntervalMs: 0, maxReportsPerRun: 10 };

    assert.equal(await ready(), false);
    await reports.append(userId, childIds[1], 'unselected', 'Other child', limits, now);
    assert.equal(await ready(), false);
    const duplicates = await Promise.all([reports.append(userId, currentChild, 'stable-call', 'Current progress', limits, now),
    otherReports.append(userId, currentChild, 'stable-call', 'Current progress', limits, now)]);

    assert.equal(duplicates[0].id, duplicates[1].id);
    assert.equal(duplicates[0].parentRunId, parentRunId);
    assert.equal(await ready(), true);
    assert.equal(await reports.hasPending(users[0], parentRunId, [currentChild]), false);
    assert.equal(await reports.hasPending(userId, originRunId, [currentChild]), false);
    const deliveries = await Promise.all([reports.take(userId, parentRunId, [currentChild], 'wait-1'),
    otherReports.take(userId, parentRunId, [currentChild], 'wait-2')]);

    assert.equal(deliveries[0].length + deliveries[1].length, 1);
    const receiptId = deliveries[0].length ? 'wait-1' : 'wait-2';

    assert.deepEqual((await new KnexSubagentProgressRepository(connections[1]).take(userId, parentRunId, [currentChild], receiptId)).map(report => report.id), [duplicates[0].id]);
    assert.equal(await ready(), false);
    assert.equal((await reports.list(userId, ids[0], 64)).length, 1);
    assert.equal((await reports.list(users[0], ids[0], 64)).length, 0);
    await reports.append(userId, currentChild, 'next-call', 'Later progress', limits, new Date(now.getTime() + 5000));
    assert.equal(await ready(), true);
    await database('runs').where({ id: parentRunId }).update({ status: 'cancelled' });
    await assert.rejects(reports.append(userId, currentChild, 'cancelled-parent', 'Late report', limits, now), { code: 'parent_run_closed' });
    await assert.rejects(reports.append(users[0], currentChild, 'foreign', 'Other owner', limits, now), { code: 'subagent_not_found' });
    assert.equal((await repository.get(userId, ids[0]))?.lifecycle, 'open');
  });

  async function claimBatch(repositories: KnexSubagentRepository[]): Promise<SubagentDispatchLease[]> {
    const results = await Promise.all(Array.from({ length: 32 }, (_, index) =>
      repositories[index % repositories.length].claimNextDispatch(randomUUID(), now, 60_000, policy)));

    return results.filter((lease): lease is SubagentDispatchLease => Boolean(lease));
  }
});

async function createCanonicalTables(database: Knex): Promise<void> {
  await database.schema.createTable('users', table => table.string('id').primary());
  await database.schema.createTable('conversations', table => {
    table.string('id').primary(); table.string('userId'); table.string('title'); table.string('purpose');
    table.string('model'); table.json('settings'); table.json('tools'); table.string('assistantId');
    table.timestamp('createdAt'); table.timestamp('lastActivityAt');
  });
  await database.schema.createTable('conversation_participants', table => {
    table.string('conversationId'); table.string('userId'); table.string('participantType'); table.string('role'); table.timestamp('joinedAt');
  });
  await database.schema.createTable('conversation_participant_state', table => {
    table.string('conversationId'); table.string('userId');
  });
  await database.schema.createTable('runs', table => {
    table.uuid('id').primary(); table.string('userId'); table.string('conversationId'); table.uuid('triggerMessageId');
    table.string('status'); table.string('statusDetail'); table.string('engineType'); table.string('subagentId');
    table.uuid('parentRunId'); table.uuid('rootRunId'); table.timestamp('createdAt'); table.timestamp('updatedAt'); table.timestamp('completedAt');
    table.timestamp('cancelRequestedAt');
  });
  await database.schema.createTable('run_execution_snapshots', table => table.uuid('runId').primary());
}
