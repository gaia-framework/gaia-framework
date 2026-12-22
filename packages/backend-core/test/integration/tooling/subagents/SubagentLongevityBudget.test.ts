import { up as inspectionUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20261222000100_conversation_inspection.js';
import { up as usageUp } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261025000100_add_subagent_usage_ledger.ts';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import knex from 'knex';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { durableLongevityPolicy, durableLongevityProfile } from '../../../acceptance/deployment/SubagentLongevityPolicy.ts';
import { SubagentRunCoordinatorImpl } from '../../../../src/core/application/services/subagents/SubagentRunCoordinatorImpl.ts';
import { SubagentAppService } from '../../../../src/core/application/services/subagents/SubagentAppService.ts';
import { KnexSubagentRepository } from '../../../../src/core/infrastructure/persistence/repositories/subagents/KnexSubagentRepository.ts';
import { up } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/subagents/20261020000100_create_subagents.ts';
import type { RunRepository } from '../../../../src/core/domain/ports/repositories/runs/RunRepository.ts';
import type { MessageRepository } from '../../../../src/core/domain/ports/repositories/conversations/MessageRepository.ts';
import type { RunExecutionSnapshotRepository } from '../../../../src/core/domain/ports/repositories/runs/RunExecutionSnapshotRepository.ts';
import type { StartRunInput } from '../../../../src/core/domain/services/runs/RunEngine.ts';

describe('Controlled durable longevity reservation capacity (actual SQLite)', () => {
  it('fits 1000 actual default-sized reservations and rejects request1001 atomically at the unchanged request cap', async function() {
    this.timeout(10_000);
    const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    const sandbox = sinon.createSandbox();
    const selected = durableLongevityProfile();
    const policy = durableLongevityPolicy();
    const runId = randomUUID();

    try {
      await db.raw('PRAGMA foreign_keys = ON');
      await db.schema.createTable('users', table => table.string('id').primary());
      await db.schema.createTable('conversations', table => table.string('id').primary());
      await db.schema.createTable('runs', table => {
        table.uuid('id').primary();
        table.string('userId');
        table.string('conversationId');
        table.timestamp('createdAt');
        table.uuid('rootRunId');
        table.uuid('parentRunId');
        table.string('status');
        table.timestamp('cancelRequestedAt');
        table.timestamp('updatedAt');
      });
      await up(db);
      await usageUp(db);
      await db.schema.createTable('run_execution_snapshots', table => table.uuid('runId').primary());
      await inspectionUp(db);
      await db('users').insert({ id: 'owner' });
      await db('runs').insert({ id: runId, userId: 'owner', status: 'running', updatedAt: new Date() });
      const config = sandbox.createStubInstance(ConfigService);

      for (const [key, value] of Object.entries({
        maxModelRequests: selected.maxModelRequests,
        maxReservedOutputTokens: selected.maxReservedOutputTokens,
        maxReservedInputTokens: 134_217_728,
        maxAdmissions: 16,
        maxTaskDurationMs: policy.watchdogMs
      }))
        config.getOptional.withArgs(`runs.subagents.${key}`).returns(value);

      config.getOptional.withArgs('ai.llm.options.maxToolCallIterations').returns(3);
      const saved: StartRunInput = {
        runId,
        userId: 'owner',
        conversationId: 'conversation',
        triggerMessageId: 'trigger',
        model: 'subagent-longevity/controlled',
        instructions: '',
        trimmedMessageHistory: [],
        subagentCoordination: true,
        execution: { durable: true, maxToolCallRounds: null, maxDurationMs: null },
        subagentBudgetReservation: { model: 'subagent-longevity/controlled', inputTokenCeiling: 32768 }
      };
      const snapshots = { getByRunId: sandbox.stub().resolves({ input: saved }), save: sandbox.stub() };
      const create = () => new SubagentRunCoordinatorImpl(new KnexSubagentRepository(db), {} as RunRepository,
        {} as MessageRepository, sandbox.createStubInstance(SubagentAppService), config,
        snapshots as unknown as RunExecutionSnapshotRepository, () => ({ names: () => new Set() }));
      const coordinator = create();

      for (let index = 0; index < selected.maxModelRequests; index++)
        await coordinator.reserveModelRequest(runId, 'owner');

      const before = await db('subagent_roots').where({ rootRunId: runId }).first();

      assert.equal(before.modelRequestCount, 1000);
      assert.equal(before.reservedOutputTokens, selected.maxModelRequests * selected.reservedOutputTokensPerRequest);
      assert.equal(before.reservedOutputTokens, 8_192_000);
      assert.equal(before.reservedInputTokens, 32_768_000);
      // Spare output capacity proves request1001 is refused by the independent request fence.
      config.getOptional.withArgs('runs.subagents.maxReservedOutputTokens').returns(selected.maxReservedOutputTokens + selected.reservedOutputTokensPerRequest);
      await assert.rejects(create().reserveModelRequest(runId, 'owner'), { code: 'budget_exhausted' });
      assert.deepEqual(await db('subagent_roots').where({ rootRunId: runId }).first(), before);
      assert.equal((await db('subagent_model_requests').where({ runId }).first()).requestCount, 1000);
      assert.deepEqual(saved.execution, { durable: true, maxToolCallRounds: null, maxDurationMs: null });
      assert.equal(policy.watchdogMs, 4_500_000);
      assert.equal(policy.pacingMs, 30_000);
      sandbox.assert.notCalled(snapshots.save);
    } finally {
      sandbox.restore();
      await db.destroy();
    }
  });
});
