import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import createKnex, { type Knex } from 'knex';
import sinon from 'sinon';
import { up as approvalsUp } from '../../db/knex/migrations/runs/20260427120000_create_run_approvals_tables.js';
import { up, down } from '../../db/knex/migrations/realtime/20260913000100_add_voice_task_control.js';
import { up as operationsUp } from '../../db/knex/migrations/realtime/20260911000300_add_voice_tool_operations.js';
import { KnexRunApprovalDao } from './KnexRunApprovalDao.js';
import type { RunApprovalCheckpoint, RunToolCallCheckpoint } from '../../../../domain/models/runs/RunApproval.js';

for (const client of ['better-sqlite3', ...(process.env.GAIA_TEST_VOICE_PG_PORT ? ['pg'] : [])])
  describe(`Voice clarification persistence and approval independence (${client})`, () => {
    let db: Knex;
    let dao: KnexRunApprovalDao;
    let schema: string;
    let runId: string;
    const references = {
      addReferences: sinon.stub().resolves(),
      replaceReferences: sinon.stub().resolves(),
      deleteReferences: sinon.stub().resolves(),
      deleteReferencesForOwners: sinon.stub().resolves()
    };

    const call = (id: string): RunToolCallCheckpoint => ({
      providerCallId: id,
      toolName: 'lookup',
      toolArguments: { city: id },
      toolArgumentsHash: `hash-${id}`,
      approvalRequired: false,
      approvalStatus: 'not_required',
      executionStatus: 'pending'
    });

    const checkpoint = (): RunApprovalCheckpoint => ({
      id: randomUUID(),
      runId,
      approvalRequestId: null,
      kind: 'voice_context',
      provider: 'openai_responses',
      status: 'executing',
      baseSnapshotRunId: runId,
      baseMessageCount: 1,
      continuationDelta: [{ type: 'function_call', call_id: 'second', arguments: '{"city":"second"}' }],
      toolCalls: [call('first'), call('second')],
      createdAt: new Date(),
      updatedAt: new Date()
    });

    beforeEach(async () => {
      schema = `voice_checkpoint_${randomUUID().replaceAll('-', '')}`;
      runId = randomUUID();
      db = client === 'pg' ? createKnex({
        client,
        searchPath: [schema, 'public'],
        connection: {
          host: '127.0.0.1',
          port: Number(process.env.GAIA_TEST_VOICE_PG_PORT),
          database: 'gaia_voice_acceptance',
          user: 'postgres',
          password: 'disposable_voice_test'
        }
      })
        : createKnex({ client, connection: { filename: ':memory:' }, useNullAsDefault: true });

      if (client === 'pg') {
        await db.raw('CREATE SCHEMA ??', [schema]);
        await db.raw('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
      }

      await db.schema.createTable('runs', table => {
        table.uuid('id').primary();
        table.string('status').notNullable().defaultTo('running');
        table.timestamp('cancelRequestedAt').nullable();
      });
      await db.schema.createTable('voice_sessions', table => table.string('sessionId').primary());
      await approvalsUp(db);
      await operationsUp(db);
      await up(db);
      await db('runs').insert({ id: runId });
      await db('voice_sessions').insert({ sessionId: 'session' });

      dao = new KnexRunApprovalDao(db, references);
    });

    afterEach(async () => {
      if (client === 'pg')
        await db.raw('DROP SCHEMA ?? CASCADE', [schema]);

      await db.destroy();
    });

    it('preserves resume eligibility and returns the exact persisted checkpoint', async () => {
      for (const kind of ['approval', 'voice_context'] as const) {
        for (const status of ['waiting', 'approved', 'rejected', 'context_wait', 'executing', 'consumed'] as const) {
          const saved = { ...checkpoint(), kind, status };

          await db('run_approval_checkpoints').insert({
            ...saved,
            toolCalls: JSON.stringify(saved.toolCalls),
            continuationDelta: JSON.stringify(saved.continuationDelta)
          });

          const resumed = await dao.markCheckpointExecuting(saved.id);
          const eligible = ['approved', 'rejected', 'context_wait'].includes(status)
            || kind === 'voice_context' && status === 'executing';

          assert.equal(Boolean(resumed), eligible, `${kind}/${status}`);

          if (eligible)
            assert.deepEqual(resumed, await dao.getCheckpointById(saved.id));
          else
            assert.equal((await dao.getCheckpointById(saved.id))?.status, status);
        }
      }

      assert.equal(await dao.markCheckpointExecuting(randomUUID()), null);
    });

    it('allows only one concurrent approval resume and never resumes a cancelled checkpoint', async () => {
      const saved = { ...checkpoint(), kind: 'approval' as const, status: 'approved' as const };

      await db('run_approval_checkpoints').insert({
        ...saved,
        toolCalls: JSON.stringify(saved.toolCalls),
        continuationDelta: JSON.stringify(saved.continuationDelta)
      });

      const claims = await Promise.all(Array.from({ length: 4 }, () => dao.markCheckpointExecuting(saved.id)));

      assert.equal(claims.filter(Boolean).length, 1);

      const winner = claims.find(Boolean)!;

      assert.deepEqual(winner.toolCalls, saved.toolCalls);
      assert.deepEqual(winner.continuationDelta, saved.continuationDelta);

      await dao.cancelActiveCheckpointAndClearContinuation(runId);

      assert.equal(await dao.markCheckpointExecuting(saved.id), null);
      assert.deepEqual((await dao.getCheckpointById(saved.id))?.continuationDelta, []);
    });

    it('retains sibling results and exact pending calls across a replacement reader', async () => {
      const saved = checkpoint();

      await dao.createVoiceContextCheckpoint(saved);

      const claims = await Promise.all([
        dao.claimCheckpointToolCallsForExecution(saved.id, ['first', 'second']),
        dao.claimCheckpointToolCallsForExecution(saved.id, ['first', 'second']),
      ]);

      assert.equal(claims.flat().length, 2, 'Each provider call has one claimant');

      await Promise.all([
        dao.recordCheckpointToolCallResults(saved.id, [{ providerCallId: 'first', executionStatus: 'succeeded', output: { value: 71 } }]),
        dao.deferCheckpointToolCalls(saved.id, ['second']),
      ]);
      await dao.suspendCheckpointForVoiceContext(saved.id);

      dao = new KnexRunApprovalDao(db, references);
      const recovered = await dao.getCheckpointById(saved.id);

      assert.equal(recovered?.status, 'context_wait');
      assert.equal(recovered?.approvalRequestId, null);
      assert.deepEqual(recovered?.continuationDelta, saved.continuationDelta);
      assert.deepEqual(recovered?.toolCalls.map(item => item.executionStatus), ['succeeded', 'pending']);
      assert.deepEqual(recovered?.toolCalls[1].toolArguments, saved.toolCalls[1].toolArguments);
      assert.equal((await db('run_approval_requests').select()).length, 0);

      await dao.markCheckpointExecuting(saved.id);

      assert.deepEqual((await dao.claimCheckpointToolCallsForExecution(saved.id, ['first', 'second'])).map(item => item.providerCallId), ['second']);

      await db('voice_tool_operations').insert({
        id: randomUUID(),
        sessionId: 'session',
        userId: 'owner',
        runId,
        taskId: 'task',
        taskRevision: 1,
        providerCallId: 'second',
        functionName: 'lookup',
        state: 'uncertain'
      });

      await assert.rejects(dao.deferCheckpointToolCalls(saved.id, ['second']), /admitted operation/);
      await assert.rejects(down(db), /compatible reader/);

      await dao.recordCheckpointToolCallResults(saved.id, [{ providerCallId: 'second', executionStatus: 'succeeded', output: { value: 72 } }]);

      const consumed = await dao.markCheckpointConsumedAndClearContinuation(saved.id);

      assert.deepEqual(consumed?.continuationDelta, []);
      assert.deepEqual(consumed?.toolCalls.map(item => item.output), [{ value: 71 }, { value: 72 }]);
    });

    it('commits exact decision metadata and rolls back the decision if its checkpoint write fails', async () => {
      const saved = checkpoint();
      const requestId = randomUUID();
      saved.kind = 'approval';
      saved.approvalRequestId = requestId;
      saved.status = 'waiting';
      saved.toolCalls[1] = { ...saved.toolCalls[1], approvalRequired: true, approvalStatus: 'pending' };

      await dao.createApprovalWithCheckpoint({
        checkpoint: saved,
        request: {
          id: requestId,
          runId,
          checkpointId: saved.id,
          userId: 'owner',
          approvalBatchHash: 'hash',
          status: 'pending',
          summary: 'Approve lookup',
          gatedToolCalls: [],
          metadata: { retained: true },
          createdAt: new Date()
        }
      });

      const rejectCheckpointWrite = (query: { sql: string }) => {
        if (query.sql.startsWith('update') && query.sql.includes('run_approval_checkpoints'))
          throw new Error('Injected checkpoint write failure');
      };

      const decision = {
        approvalRequestId: requestId,
        status: 'approved' as const,
        decidedAt: new Date(),
        decidedByUserId: 'owner'
      };
      db.on('query', rejectCheckpointWrite);

      try {
        await assert.rejects(dao.markRequestDecided(decision), /Injected checkpoint write failure/);
      }
      finally {
        db.off('query', rejectCheckpointWrite);
      }

      assert.equal((await dao.getRequestById(requestId))?.status, 'pending');
      assert.equal((await dao.getCheckpointById(saved.id))?.status, 'waiting');

      const decided = await dao.markRequestDecided(decision);

      assert.deepEqual(decided, await dao.getRequestById(requestId));
      assert.equal(decided?.checkpointId, saved.id);
      assert.equal(decided?.runId, runId);
      assert.equal(decided?.userId, 'owner');
      assert.deepEqual(decided?.metadata, { retained: true });

      const current = await dao.getCheckpointById(saved.id);

      assert.equal(current?.toolCalls[0].approvalStatus, 'not_required');
      assert.equal(current?.toolCalls[1].approvalStatus, 'approved');
      assert.deepEqual(current?.toolCalls[1].toolArguments, saved.toolCalls[1].toolArguments);
      assert.equal(await dao.markRequestDecided({ ...decision, status: 'rejected' }), null);
    });

    it('preserves the single approval decision when a clarification pause races with it', async () => {
      const saved = checkpoint();
      const requestId = randomUUID();
      saved.kind = 'approval';
      saved.approvalRequestId = requestId;
      saved.status = 'waiting';
      saved.toolCalls[1] = { ...saved.toolCalls[1], approvalRequired: true, approvalStatus: 'pending' };

      await dao.createApprovalWithCheckpoint({
        checkpoint: saved,
        request: {
          id: requestId,
          runId,
          checkpointId: saved.id,
          userId: 'owner',
          approvalBatchHash: 'hash',
          status: 'pending',
          summary: 'Approve lookup',
          gatedToolCalls: [],
          createdAt: new Date()
        }
      });

      const decision = {
        approvalRequestId: requestId,
        runId,
        userId: 'owner',
        status: 'approved' as const,
        decidedAt: new Date(),
        decidedByUserId: 'owner'
      };
      const decisions = await Promise.all([dao.markRequestDecided(decision), dao.markRequestDecided({ ...decision, status: 'rejected' })]);

      assert.equal(decisions.filter(Boolean).length, 1);

      const decided = await dao.getCheckpointById(saved.id);

      await dao.suspendCheckpointForVoiceContext(saved.id);

      const held = await dao.getCheckpointById(saved.id);

      assert.equal(held?.status, 'context_wait');
      assert.deepEqual(held?.toolCalls, decided?.toolCalls);
      assert.equal((await dao.getRequestById(requestId))?.status, decisions.find(Boolean)?.status);
    });
  });
