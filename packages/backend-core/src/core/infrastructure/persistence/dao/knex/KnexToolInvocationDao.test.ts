import { expect } from 'chai';
import assert from 'node:assert/strict';
import createKnex, { type Knex } from 'knex';
import sinon from 'sinon';
import { randomUUID } from 'node:crypto';
import { KnexToolInvocationDao } from './KnexToolInvocationDao.js';
import { KnexRunApprovalDao } from './KnexRunApprovalDao.js';
import { up as createApprovalTables } from '../../db/knex/migrations/runs/20260427120000_create_run_approvals_tables.js';
import type { MediaReferenceRecorder } from '../../repositories/media/KnexMediaReferenceRecorder.js';
import type { ToolInvocationUpsertInput } from '../../../../domain/models/tools/ToolInvocation.js';

describe('KnexToolInvocationDao status-only updates', () => {
  let knex: Knex;
  let dao: KnexToolInvocationDao;
  let schema: string | undefined;
  const references = {
    addReferences: sinon.stub().resolves(),
    replaceReferences: sinon.stub().resolves(),
    deleteReferences: sinon.stub().resolves(),
    deleteReferencesForOwners: sinon.stub().resolves()
  } satisfies MediaReferenceRecorder;
  const initial: ToolInvocationUpsertInput = {
    id: 'invocation',
    runId: 'run',
    toolId: 'camera',
    functionName: 'snapshot',
    status: 'requires_approval',
    contentItemId: 'content',
    displayArguments: { value: { source: 'camera' } },
    providerRefs: [{ provider: 'openai', providerToolCallId: 'call', providerResponseId: 'response' }],
  };

  beforeEach(async () => {
    if (process.env.GAIA_APPROVAL_TEST_POSTGRES_URL) {
      schema = `approval_status_${randomUUID().replaceAll('-', '')}`;
      knex = createKnex({
        client: 'pg',
        connection: process.env.GAIA_APPROVAL_TEST_POSTGRES_URL,
        searchPath: [schema, 'public'],
        pool: { min: 0, max: 4 }
      });

      await knex.raw('CREATE SCHEMA ??', [schema]);
    } else {
      knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    }

    await knex.schema.createTable('tool_invocations', table => {
      table.string('id').primary();

      for (const name of [
        'runId',
        'conversationId',
        'messageId',
        'contentItemId',
        'toolId',
        'functionName',
        'status',
        'displayArguments',
        'displayResult',
        'providerRefs'
      ])
        table.text(name).nullable();

      table.timestamp('createdAt');
      table.timestamp('updatedAt');
    });

    dao = new KnexToolInvocationDao(knex, references);
  });

  afterEach(async () => {
    if (schema)
      await knex.raw('DROP SCHEMA ?? CASCADE', [schema]);

    schema = undefined;

    await knex.destroy();

    sinon.resetHistory();
  });

  it('recovers only completed display results for the requested conversation, Runs and receipt functions', async () => {
    const saved = { ...initial, conversationId: 'order', status: 'completed' as const, displayResult: { value: 'saved' } };
    await dao.upsert(saved);
    await dao.upsert({ ...saved, id: 'other-run', runId: 'elsewhere' });
    await dao.upsert({ ...saved, id: 'other-conversation', conversationId: 'elsewhere' });
    await dao.upsert({ ...saved, id: 'other-function', functionName: 'other' });
    await dao.upsert({ ...saved, id: 'failed', status: 'failed' });
    const results = await dao.getCompletedResults('order', ['run'], ['snapshot']);
    expect(results.map(result => result.id)).to.deep.equal([initial.id]);
    expect(results[0].displayResult).to.deep.equal(saved.displayResult);
  });

  it('advances only the stored status and preserves newer fields and terminal outcomes on replay', async () => {
    await dao.upsert(initial);
    await dao.linkToMessageByRunId(initial.runId, 'linked');
    references.replaceReferences.resetHistory();
    const executing = await dao.updateStatus(initial.runId, initial.id, 'executing');

    expect(executing.messageId).to.equal('linked');
    expect(executing.displayArguments).to.deep.equal(initial.displayArguments);
    expect(executing.providerRefs).to.deep.equal(initial.providerRefs);
    expect((await dao.updateStatus(initial.runId, initial.id, 'rejected')).status).to.equal('executing');
    sinon.assert.notCalled(references.replaceReferences);

    await dao.upsert({ ...executing, status: 'completed', displayResult: { value: 391 } });
    const replay = await dao.updateStatus(initial.runId, initial.id, 'approved');
    expect(replay.status).to.equal('completed');
    expect(replay.displayResult).to.deep.equal({ value: 391 });
    await assert.rejects(dao.updateStatus('different-run', initial.id, 'approved'), /not persisted/);
  });

  it('preserves arguments, provider identity and media references through progress and completion', async () => {
    await dao.upsert(initial);
    await dao.upsert({ ...initial, status: 'approved', displayArguments: undefined });
    await dao.upsert({
      ...initial,
      status: 'executing',
      displayArguments: undefined,
      providerRefs: undefined
    });

    const completed = await dao.upsert({
      ...initial,
      status: 'completed',
      displayArguments: undefined,
      displayResult: { value: { mediaId: 'durable-media' } }
    });

    expect(completed.displayArguments).to.deep.equal(initial.displayArguments);
    expect(completed.providerRefs).to.deep.equal(initial.providerRefs);
    expect(references.replaceReferences.lastCall.args[3]).to.deep.equal({
      displayArguments: initial.displayArguments,
      displayResult: completed.displayResult,
    });

    const replay = await dao.upsert({ ...initial, status: 'executing' });

    expect(replay.status).to.equal('completed');
    expect(replay.displayResult).to.deep.equal(completed.displayResult);
    expect((await dao.getByRunId('different-run'))).to.deep.equal([]);
  });

  it('recovers retained terminal checkpoint outcomes after consumption on the configured database', async () => {
    await knex.schema.createTable('runs', table => table.uuid('id').primary());
    await createApprovalTables(knex);

    const runId = randomUUID();
    const checkpointId = randomUUID();
    const requestId = randomUUID();
    const now = new Date();

    await knex('runs').insert({ id: runId });
    await knex('run_approval_checkpoints').insert({
      id: checkpointId,
      runId,
      approvalRequestId: requestId,
      provider: 'openai_responses',
      status: 'approved',
      baseSnapshotRunId: runId,
      baseMessageCount: 1,
      continuationDelta: JSON.stringify([{ opaque: 'acceptance-only' }]),
      toolCalls: JSON.stringify([
        {
          providerCallId: 'call',
          toolName: 'snapshot',
          toolArguments: {},
          toolArgumentsHash: 'hash',
          approvalRequired: true,
          approvalStatus: 'approved',
          executionStatus: 'pending'
        }
      ]),
      createdAt: now,
      updatedAt: now,
    });
    await knex('run_approval_requests').insert({
      id: requestId,
      runId,
      userId: randomUUID(),
      checkpointId,
      approvalBatchHash: 'batch',
      gatedToolCalls: JSON.stringify([]),
      status: 'approved',
      summary: 'Acceptance operation',
      createdAt: now,
    });

    const approvals = new KnexRunApprovalDao(knex, references);

    await approvals.markCheckpointExecuting(checkpointId);

    const claims = await Promise.all([
      approvals.claimCheckpointToolCallsForExecution(checkpointId, ['call']),
      approvals.claimCheckpointToolCallsForExecution(checkpointId, ['call']),
    ]);

    expect(claims.flat()).to.have.length(1);

    await approvals.recordCheckpointToolCallResults(checkpointId, [
      {
        providerCallId: 'call',
        executionStatus: 'succeeded',
        output: { mediaId: 'durable-media' },
      }
    ]);
    await approvals.markCheckpointConsumedAndClearContinuation(checkpointId);

    expect(await approvals.getActiveCheckpointForRun(runId)).to.be.null;

    const retained = await approvals.getToolCallCheckpointsForRun(runId);

    expect(retained).to.have.length(1);
    expect(retained[0]).to.have.all.keys('id', 'runId', 'provider', 'toolCalls');
    expect(retained[0].toolCalls[0]).to.include({ executionStatus: 'succeeded' });
    expect(retained[0].toolCalls[0].output).to.deep.equal({ mediaId: 'durable-media' });
    expect(await approvals.getToolCallCheckpointsForRun(randomUUID())).to.deep.equal([]);
  });

  it('does not replace a terminal outcome with a conflicting terminal result', async () => {
    await dao.upsert({ ...initial, status: 'rejected' });

    const replay = await dao.upsert({ ...initial, status: 'completed', displayResult: { value: 'incorrect' } });

    expect(replay.status).to.equal('rejected');
    expect(replay.displayResult).to.be.undefined;
    expect(await dao.getByRunId('run')).to.have.length(1);
  });

  it('serializes concurrent progress and completion without losing the terminal result', async () => {
    await dao.upsert(initial);
    await Promise.all([
      dao.upsert({ ...initial, status: 'completed', displayResult: { value: 'done' } }),
      dao.upsert({ ...initial, status: 'approved' }),
      dao.upsert({ ...initial, status: 'executing' }),
      dao.upsert({ ...initial, status: 'requires_approval' }),
    ]);

    const current = await dao.getById(initial.id);

    expect(current?.status).to.equal('completed');
    expect(current?.displayResult).to.deep.equal({ value: 'done' });
    expect(current?.providerRefs).to.deep.equal(initial.providerRefs);
  });

  it('creates a new record without rereading or rewriting it inside the transaction', async () => {
    const queries: string[] = [];

    const observe = (query: { sql: string }) => {
      queries.push(query.sql);
    };

    knex.on('query', observe);
    const createdAt = new Date('2026-01-01T00:00:00Z');
    const before = Date.now();
    let saved;

    try {
      saved = await dao.upsert({
        ...initial,
        providerRefs: undefined,
        createdAt,
        updatedAt: createdAt
      });
    }
    finally {
      knex.off('query', observe);
    }

    expect(saved.createdAt).to.deep.equal(createdAt);
    expect(saved.updatedAt.getTime()).to.be.at.least(before);
    expect(saved.providerRefs).to.deep.equal([]);
    expect(saved.displayArguments).to.deep.equal(initial.displayArguments);
    expect(queries.filter(sql => /^update\b/i.test(sql))).to.have.length(0);

    const commit = queries.findIndex(sql => /^commit\b/i.test(sql));

    expect(commit).to.be.greaterThan(-1);
    expect(queries.slice(0, commit).filter(sql => /^select\b/i.test(sql))).to.have.length(0);
    expect(queries.slice(commit + 1).filter(sql => /^select\b/i.test(sql))).to.have.length(0);
  });

  it('rolls back a new record when durable media reference tracking fails', async () => {
    references.replaceReferences.callsFake(async () => {
      throw new Error('reference write failed');
    });

    try {
      let failure: unknown;

      try {
        await dao.upsert(initial);
      } catch (error) {
        failure = error;
      }

      expect(failure).to.be.instanceOf(Error);
      expect(await dao.getById(initial.id)).to.be.null;
    } finally {
      references.replaceReferences.resetBehavior();
      references.replaceReferences.resolves();
    }

    expect((await dao.upsert(initial)).status).to.equal('requires_approval');
  });

  it('does not publish success before a new record and its references have committed', async () => {
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    references.replaceReferences.callsFake(async () => {
      entered();

      await gate;
    });
    let settled = false;
    const write = dao.upsert(initial).then(value => {
      settled = true;

      return value;
    });

    try {
      await started;

      expect(settled).to.equal(false);

      if (schema)
        expect(await knex('tool_invocations').where({ id: initial.id }).first()).to.be.undefined;
    } finally {
      release();

      await write;

      references.replaceReferences.resetBehavior();
      references.replaceReferences.resolves();
    }

    expect(settled).to.equal(true);
    expect((await dao.getById(initial.id))?.status).to.equal('requires_approval');
  });

  it('serializes competing first inserts and later progress without losing a terminal outcome', async () => {
    await Promise.all([
      dao.upsert(initial),
      dao.upsert({ ...initial, status: 'completed', displayResult: { value: 'done' } }),
      dao.upsert({ ...initial, status: 'executing', displayArguments: undefined }),
    ]);

    const saved = await dao.getById(initial.id);

    expect(saved?.status).to.equal('completed');
    expect(saved?.displayResult).to.deep.equal({ value: 'done' });
    expect(saved?.displayArguments).to.deep.equal(initial.displayArguments);
    expect(saved?.providerRefs).to.deep.equal(initial.providerRefs);
    expect(await dao.getByRunId(initial.runId)).to.have.length(1);
  });

  it('normalizes new provider references exactly as the existing merge path', async () => {
    const providerRefs = [
      { provider: 'openai', providerToolCallId: 'same', providerResponseId: 'first' },
      { provider: 'openai', providerToolCallId: 'same', providerResponseId: 'second' },
    ];
    const first = await dao.upsert({ ...initial, providerRefs });
    const repeated = await dao.upsert({ ...initial, providerRefs });

    expect(first.providerRefs).to.deep.equal(repeated.providerRefs);
    expect(first.providerRefs).to.deep.equal([providerRefs[1], providerRefs[1]]);
  });


  it('updates progress without replacing unchanged references or reading after commit', async () => {
    await dao.upsert(initial);
    references.replaceReferences.resetHistory();
    const queries: string[] = [];
    const observe = (query: { sql: string }) => queries.push(query.sql);
    knex.on('query', observe);

    try {
      const saved = await dao.upsert({ ...initial, status: 'approved' });
      expect(saved.status).to.equal('approved');
      expect(saved.displayArguments).to.deep.equal(initial.displayArguments);
      sinon.assert.notCalled(references.replaceReferences);
      expect(queries.filter(sql => /^select\b/i.test(sql))).to.have.length(1);
      const commit = queries.findIndex(sql => /^commit\b/i.test(sql));
      expect(commit).to.be.greaterThan(-1);
      expect(queries.slice(commit + 1)).to.deep.equal([]);
    } finally {
      knex.off('query', observe);
    }
  });

  it('rolls back progress and changed display content together if reference tracking fails', async () => {
    await dao.upsert(initial);
    references.replaceReferences.rejects(new Error('reference update failed'));

    try {
      let error: unknown;
      try {
        await dao.upsert({ ...initial, status: 'completed', displayResult: { value: { mediaId: 'new-media' } } });
      } catch (caught) {
        error = caught;
      }
      expect(error).to.be.instanceOf(Error);
      const saved = await dao.getById(initial.id);
      expect(saved?.status).to.equal('requires_approval');
      expect(saved?.displayResult).to.be.undefined;
    } finally {
      references.replaceReferences.resetBehavior();
      references.replaceReferences.resolves();
    }
  });

});
