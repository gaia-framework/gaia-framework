import 'reflect-metadata';
import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import { RunInspectionService } from '../../../../application/services/runs/RunInspectionService.js';
import { RunInspectionSchema } from '../../../api/v1/routers/runs/openapi/RunInspection.openapi.js';
import { KnexRunInspectionReader } from './KnexRunInspectionReader.js';

const runId = '949b1504-9e33-4607-9ad4-1077eb16d13d';
const child = '3825ffc3-1b82-43db-a322-99d7c5e34a37';
const userId = 'owner';
const at = (ms: number) => new Date(Date.UTC(2026, 11, 5, 12, 0, 0, ms));

describe('Owner-scoped Run inspection', () => {
  let db: Knex;
  let inspector: RunInspectionService;

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });

    for (const [table, fields] of Object.entries({
      run_operation_batches: 'id runId createdAt diagnostics',
      runs: 'id userId status statusDetail origin createdAt completedAt parentRunId errorMessage',
      run_execution_snapshots: 'runId payload',
      run_continuations: 'runId state',
      run_events: 'id runId createdAt type payload',
      tool_invocations: 'id runId createdAt functionName status displayResult',
      run_approval_requests: 'id runId userId createdAt decidedAt status summary',
      subagent_usage_reservations: 'id runId userId createdAt reservedCostMicroUnits estimatedCostMicroUnits actualUsage',
    })) {
      await db.schema.createTable(table, t => {
        for (const field of fields.split(' ')) {
          if (field.endsWith('At')) t.integer(field);
          else t.text(field);
        }
      });
    }

    await db.schema.createTable('run_feedback', t => {
      t.text('runId').primary();
      t.text('rating');
      t.text('reason');
      t.timestamp('updatedAt');
    });
    await db('runs').insert({
      id: runId, userId, status: 'completed', createdAt: at(0), completedAt: at(700), errorMessage: 'private',
    });
    inspector = new RunInspectionService(new KnexRunInspectionReader(db));
  });

  afterEach(async () => { await db.destroy(); });

  it('combines owned generations once, keeping explicit zero, partial usage and estimates distinct', async () => {
    const grandchild = '3825ffc3-1b82-43db-a322-99d7c5e34a38';
    await db('runs').insert([
      { id: child, parentRunId: runId, userId, createdAt: at(10), status: 'completed' },
      { id: grandchild, parentRunId: child, userId, createdAt: at(20), status: 'running' },
      { id: 'private', parentRunId: child, userId: 'other', createdAt: at(30), status: 'running' },
    ]);
    for (const [i, id] of [runId, child, grandchild, 'private'].entries()) {
      await db('subagent_usage_reservations').insert({
        id, runId: id, userId, createdAt: at(i),
        actualUsage: JSON.stringify(i === 2 ? {} : { inputTokens: i, outputTokens: 0, costMicroUnits: i }),
        estimatedCostMicroUnits: i + 10,
      });
    }
    const detail = await inspector.inspect(userId, runId);
    assert.deepEqual(detail?.tree?.nodes.map(n => n.runId), [runId, child, grandchild]);
    assert.equal(detail?.tree?.partial, false);
    assert.equal(detail?.tree?.usage.reportedCostMicroUnits, 1);
    assert.equal(detail?.tree?.usage.estimatedCostMicroUnits, 12);
    assert.equal(detail?.tree?.usage.missingTokenReports, 1);
    assert.equal(detail?.tree?.usage.inputTokens, 1);
    assert.equal(detail?.tree?.usage.outputTokens, 0);
    assert.equal(detail?.usage.reportedCostMicroUnits, 0);
    assert.equal(detail?.tree?.usage.reservations, 3);
  });

  it('restricts feedback to owned terminal runs and updates without duplicating', async () => {
    const rating = { rating: 'negative', reason: 'incorrect' } as const;
    assert.equal(await inspector.saveFeedback('other', runId, rating), false);
    assert.equal(await inspector.saveFeedback(userId, runId, rating), true);
    assert.deepEqual((await inspector.inspect(userId, runId))?.feedback, rating);
    assert.equal(await inspector.saveFeedback(userId, runId, { rating: 'positive' }), true);
    assert.equal((await db('run_feedback')).length, 1);
    assert.equal((await inspector.inspect(userId, runId))?.feedback?.reason, undefined);
    await db('runs').where({ id: runId }).update({ status: 'running' });
    assert.equal(await inspector.saveFeedback(userId, runId, rating), false);
  });

  it('keeps valid measurements when another diagnostic batch is malformed', async () => {
    const operation = { kind: 'model', at: at(2).toISOString(), status: 'completed' };
    await db('run_operation_batches').insert([
      { id: 'invalid-json', runId, createdAt: at(0), diagnostics: '{' },
      { id: 'invalid-shape', runId, createdAt: at(1), diagnostics: '{"operations":[null]}' },
      { id: 'valid', runId, createdAt: at(2), diagnostics: JSON.stringify({
        operations: [{ ...operation, prompt: 'private' }], truncated: false, warnings: [],
      }) },
    ]);

    const detail = await inspector.inspect(userId, runId);
    assert.deepEqual(detail?.diagnostics?.operations, [operation]);
    assert.equal(detail?.diagnostics?.truncated, true);
  });

  it('merges the latest ten batches, sorts by event time and reports missing measurements', async () => {
    for (let n = 0; n < 12; n++) {
      await db('run_operation_batches').insert({
        id: String(n), runId, createdAt: at(n), diagnostics: JSON.stringify({
          operations: [{ kind: 'context', at: at(20 - n).toISOString(), status: 'completed' }],
          context: { includedMemories: n }, truncated: false, warnings: ['repeated_tool'],
        }),
      });
    }
    const detail = await inspector.inspect(userId, runId);
    assert.equal(detail?.diagnostics?.operations.length, 10);
    assert.equal(detail?.diagnostics?.operations[0].at, at(9).toISOString());
    assert.equal(detail?.diagnostics?.context?.includedMemories, 11);
    assert.deepEqual(detail?.diagnostics?.warnings, ['repeated_tool']);
    assert.equal(detail?.diagnostics?.truncated, true);
  });

  it('keeps inaccessible and absent Runs indistinguishable', async () => {
    assert.equal(await inspector.inspect('other', runId), null);
    assert.equal(await inspector.inspect(userId, child), null);
  });

  it('projects metadata only, orders records and separates reported, estimated and unknown usage', async () => {
    await db('run_execution_snapshots').insert({
      runId,
      payload: JSON.stringify({
        model: 'example/assistant', trimmedMessageHistory: ['private', 'private'], tools: ['private'],
        traceContext: { traceId: 'a'.repeat(32) }, contextScope: { mode: 'project-only' },
        memoryContextRange: { claims: ['private'] }, instructions: 'private',
      }),
    });
    await db('run_continuations').insert({
      runId, state: JSON.stringify({ compactions: 1, contextCountingSkips: 0, workingContext: ['private'] }),
    });
    await db('run_events').insert([
      { id: 'a', runId, type: 'run.created', createdAt: at(1), payload: 'private' },
      { id: 'b', runId, type: 'run.waiting_for_subagents', createdAt: at(310), payload: 'private' },
      { id: 'c', runId, type: 'private', createdAt: at(320), payload: 'private' },
    ]);
    await db('runs').insert([
      { id: child, userId, parentRunId: runId, status: 'completed', createdAt: at(300), completedAt: at(390) },
      { id: 'private', userId: 'other', parentRunId: runId, status: 'failed', createdAt: at(400) },
    ]);
    await db('tool_invocations').insert({
      id: 't', runId, functionName: 'example_tool', createdAt: at(150), status: 'completed', displayResult: 'private',
    });
    await db('run_approval_requests').insert({
      id: 'request', runId, userId, status: 'approved', createdAt: at(200), decidedAt: at(250), summary: 'private',
    });

    const reservation = { runId, userId, reservedCostMicroUnits: 500 };

    await db('subagent_usage_reservations').insert([
      { ...reservation, id: 'f', createdAt: at(100), actualUsage: JSON.stringify({
        inputTokens: 12, outputTokens: 3, cachedInputTokens: 10, reasoningOutputTokens: 2, costMicroUnits: 0, extras: 'private',
      }), estimatedCostMicroUnits: 40 },
      { ...reservation, id: 'g', createdAt: at(400), actualUsage: JSON.stringify({
        inputTokens: 18, outputTokens: 2,
      }), estimatedCostMicroUnits: 50 },
      { ...reservation, id: 'h', createdAt: at(600) },
      { ...reservation, id: 'i', runId: child, createdAt: at(310), actualUsage: JSON.stringify({ inputTokens: 99 }) },
      { ...reservation, id: 'j', userId: 'other', createdAt: at(390) },
    ]);

    const raw = JSON.stringify(await inspector.inspect(userId, runId));

    assert.doesNotMatch(raw, /private/u);
    const result = RunInspectionSchema.parse(JSON.parse(raw));
    assert.equal(result.admissionTraceId, 'a'.repeat(32));
    assert.deepEqual(result.gaps, []);
    assert.deepEqual(result.context, {
      historyMessages: 2, availableTools: 1, memoryClaims: 1, scope: 'project-only', compactions: 1, contextCountingSkips: 0,
    });
    assert.deepEqual(result.usage, {
      reservations: 3, inputTokens: 30, outputTokens: 5, cachedInputTokens: 10, reasoningOutputTokens: 2,
      reportedCostMicroUnits: 0, estimatedCostMicroUnits: 50, unpriced: 1, missingTokenReports: 1,
    });
    assert.deepEqual(result.timeline.map(e => e.kind), [
      'state', 'reservation', 'tool', 'approval', 'subagent', 'state', 'reservation', 'reservation', 'state',
    ]);
    assert.deepEqual(result.timeline[3], {
      kind: 'approval', at: at(200).toISOString(), decidedAt: at(250).toISOString(), status: 'approved',
    });
    assert.deepEqual(result.timeline[7], {
      kind: 'reservation', at: at(600).toISOString(), usage: {}, reservedCostMicroUnits: 500,
    });
  });

  it('distinguishes retained child events from a pruned history without a run.created event', async () => {
    await db('runs').insert({
      id: child, userId, parentRunId: runId, status: 'completed', createdAt: at(100), completedAt: at(300),
    });
    await db('run_execution_snapshots').insert({ runId: child, payload: JSON.stringify({ model: 'example/worker' }) });
    await db('run_events').insert([
      { id: 'parent', runId, type: 'run.created', createdAt: at(0) },
      { id: 'child', runId: child, type: 'run.completed', createdAt: at(300), payload: 'private' },
    ]);

    const retained = await inspector.inspect(userId, child);
    assert.deepEqual(retained?.gaps, []);
    assert.deepEqual(retained?.timeline, [
      { kind: 'state', state: 'created', at: at(100).toISOString() },
      { kind: 'state', state: 'completed', at: at(300).toISOString() },
    ]);

    await db('run_events').where({ runId: child }).delete();
    assert.deepEqual((await inspector.inspect(userId, child))?.gaps, ['events_unavailable']);
  });

  it('uses the recorded failure time only when a failed run has no terminal timestamp', async () => {
    await db('runs').where({ id: runId }).update({ status: 'failed', completedAt: null });
    await db('run_events').insert({
      id: 'failure', runId, type: 'run.failed', createdAt: at(800), payload: 'private',
    });

    const failed = await inspector.inspect(userId, runId);
    assert.equal(failed?.completedAt, at(800).toISOString());
    assert.deepEqual(failed?.timeline.at(-1), { kind: 'state', state: 'failed', at: at(800).toISOString() });

    await db('runs').where({ id: runId }).update({ completedAt: at(700) });
    const timed = await inspector.inspect(userId, runId);
    assert.equal(timed?.timeline.length, 2);
    assert.equal(timed?.completedAt, at(700).toISOString());
  });

  it('reports missing records without inventing usage and limits history to the most recent records', async () => {
    const result = await inspector.inspect(userId, runId);
    assert.deepEqual(result?.gaps, ['snapshot_unavailable', 'events_unavailable']);
    assert.equal(result?.usage.inputTokens, undefined);

    await db('subagent_usage_reservations').insert(Array.from({ length: 101 }, (_, n) => ({
      id: String(n), runId, userId, createdAt: at(n), actualUsage: JSON.stringify({ inputTokens: n ? 1 : 500 }),
    })));

    const limited = await inspector.inspect(userId, runId);
    assert.equal(limited?.usage.inputTokens, 100);
    assert.equal(limited?.usage.unpriced, 100);
    assert.ok(limited?.gaps.includes('records_limited'));
  });
});
