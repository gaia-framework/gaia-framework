import 'reflect-metadata';
import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import { RunInspectionService } from '../../../../application/services/runs/RunInspectionService.js';
import { ConversationInspectionSchema, RunInspectionSchema } from '../../../api/v1/routers/runs/openapi/RunInspection.openapi.js';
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
      subagent_boards: 'rootRunId userId data status',
      subagent_board_events: 'rootRunId userId data sequence',
      conversations: 'id userId',
      runs: 'id conversationId rootRunId userId status statusDetail origin createdAt completedAt parentRunId errorMessage',
      run_execution_snapshots: 'runId payload inspectionVersions',
      run_continuations: 'runId state',
      run_events: 'id runId createdAt type payload',
      tool_invocations: 'id runId createdAt functionName status displayResult',
      run_approval_requests: 'id runId userId createdAt decidedAt status summary',
      subagent_usage_reservations: 'id runId requestModel userId createdAt reservedCostMicroUnits estimatedCostMicroUnits actualUsage',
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

  it('inspects parallel attempts, revisions, overlapping approvals and peer retrieval without disclosing content', async () => {
    const second = 'efeb8a04-c26a-4be7-94fa-55ded99ae424';
    const retry = '7956c338-e465-43f6-afa7-9bba607d96da';
    const conversationId = '9571589f-1aaf-4dc5-94d2-4e80199e45d0';
    const times = [[0, 28000], [100, 14100], [200, 14990], [16900, 25900]];
    const ids = [runId, child, second, retry];

    await db('conversations').insert({ id: conversationId, userId });
    await db('runs').update({ conversationId, completedAt: at(28000) });
    await db.schema.createTable('subagent_roots', table => {
      table.text('userId');
      table.text('rootRunId');
      table.integer('maxRequests');
      table.integer('modelRequestCount');
    });
    await db('subagent_roots').insert({ userId, rootRunId: runId, maxRequests: 10, modelRequestCount: 4 });

    for (const [index, id] of ids.entries()) {
      const [start, end] = times[index];
      const model = index === 1 ? 'google/gemini-3.5-flash' : 'openai/gpt-6-luna';
      if (index) {
        await db('runs').insert({
          id, userId, parentRunId: runId, rootRunId: runId,
          createdAt: at(start), completedAt: at(end), status: 'completed',
        });
      }
      await db('run_events').insert({ id, runId: id, type: 'run.created', createdAt: at(start) });
      await db('run_execution_snapshots').insert({ runId: id, payload: JSON.stringify({ model }) });
      await db('subagent_usage_reservations').insert({
        id, runId: id, userId, createdAt: at(start), requestModel: model, estimatedCostMicroUnits: '1200',
        actualUsage: JSON.stringify({ inputTokens: 600, outputTokens: 80, costMicroUnits: index === 3 ? undefined : 1500 }),
      });
    }

    await db('run_approval_requests').insert([500, 1500].map((start, index) => ({
      id: String(index), runId: child, userId, status: 'approved',
      createdAt: at(start), decidedAt: at(start + 3000), summary: 'private',
    })));

    function attempt(index: number, decision: string) {
      const [start, end] = times[index];
      return {
        childRunId: ids[index], attempt: index === 3 ? 2 : 1, status: 'completed',
        admittedAt: +at(start), completedAt: +at(end), decidedAt: +at(end + 500),
        decision, reason: 'private', instructions: 'private',
      };
    }

    const board = {
      rootRunId: runId, objective: 'private', status: 'complete',
      observation: {
        tasks: 2, attempts: 3, accepted: 2, startedAt: +at(0), finishedAt: +at(27500),
        admissions: [
          { childRunId: child, role: 'planner', worker: 1 },
          { childRunId: second, role: 'analyst', worker: 2 },
          { childRunId: retry, role: 'analyst', worker: 2 },
        ],
      },
      tasks: [
        { key: 'capacity', role: 'planner', dependsOn: [], state: 'accepted', attempts: [attempt(1, 'accept')] },
        { key: 'costs', role: 'analyst', dependsOn: [], state: 'accepted', attempts: [attempt(2, 'revise'), attempt(3, 'accept')] },
      ],
      notes: [
        { senderRunId: child, recipientRunId: second, createdAt: at(5100), deliveredAt: at(6200), text: 'private' },
        { senderRunId: second, recipientRunId: child, createdAt: at(7200), text: 'private' },
      ],
    };

    await db('subagent_boards').insert({ rootRunId: runId, userId, status: board.status, data: JSON.stringify(board) });
    await db('subagent_board_events').insert(['block', 'revise', 'accept'].map((kind, index) => ({
      rootRunId: runId,
      userId,
      sequence: index + 1,
      data: JSON.stringify({
        taskKey: 'costs', actor: 'lead', reason: 'private', kind, attempt: index === 2 ? 2 : 1,
        createdAt: at(times[index === 2 ? 3 : 2][1] + (index === 0 ? 100 : 500)),
      }),
    })));
    const inspection = await inspector.inspect(userId, runId);
    const run = RunInspectionSchema.parse(inspection);
    const conversation = ConversationInspectionSchema.parse(await inspector.inspectConversation(userId, conversationId));
    const team = run.team!;

    assert.equal(team.peakConcurrentAttempts, 2);
    assert.equal(team.assignments[0].attempts[0].approvalWaitMs, 4000);
    assert.equal(team.assignments[1].attempts[1].revisionRequested, true);
    assert.deepEqual(team.assignments[1].attempts.map(a => a.worker), [2, 2]);
    assert.equal(team.assignments[0].attempts[0].role, 'planner');
    assert.deepEqual(team.assignments[1].reviews?.map(review => review.decision), ['block', 'revise', 'accept']);
    assert.equal(team.assignments[1].attempts[0].reviewWaitMs, 100);
    assert.equal(team.assignments[1].attempts[1].reviewWaitMs, 500);
    assert.deepEqual(team.messages.map(note => note.status), ['retrieved', 'unretrieved']);
    assert.equal(team.allowances[0].remaining, 6);
    assert.equal(run.tree?.usage.reportedCostMicroUnits, 4500);
    assert.equal(run.tree?.usage.estimatedCostMicroUnits, 1200);
    assert.equal(conversation.turns[0].team?.attempts, 3);
    assert(!JSON.stringify([inspection, conversation]).includes('private'));
    assert.equal(await inspector.inspect('other', runId), null);
    assert.equal((await inspector.inspect(userId, child))?.team, undefined);
  });

  it('aggregates owner-only model usage and descendants once without leaking raw context', async () => {
    await db('conversations').insert({ id: 'chat', userId });
    await db('runs').update({ conversationId: 'chat' });
    await db('runs').insert([
      { id: child, parentRunId: runId, rootRunId: runId, userId, createdAt: at(1) },
      { id: 'foreign', parentRunId: runId, rootRunId: runId, userId: 'other', createdAt: at(2) },
    ]);
    const versions = { tools: '0123456789abcdef' };
    await db('run_execution_snapshots').insert({
      runId, inspectionVersions: JSON.stringify({ ...versions, instructions: 'private', secret: 'private' }),
      payload: JSON.stringify({ model: 'google/main', trimmedMessageHistory: ['private'] }),
    });
    for (const [id, count] of [42, 100].entries()) {
      await db('run_operation_batches').insert({
        id: String(id), runId, createdAt: at(id + 1),
        diagnostics: JSON.stringify({ context: { firstPreparedInputTokens: count, preparedInputTokens: 1234 } }),
      });
    }
    await db('tool_invocations').insert([{ runId }, { runId: child }, { runId: 'foreign' }]);
    await db('subagent_usage_reservations').insert([
      { id: 'a', runId, userId, requestModel: 'google/main', estimatedCostMicroUnits: '90',
        actualUsage: JSON.stringify({ inputTokens: 0, outputTokens: 8, costMicroUnits: 0 }) },
      { id: 'b', runId: child, userId, requestModel: 'openai/worker', estimatedCostMicroUnits: '20',
        actualUsage: JSON.stringify({ inputTokens: 10, outputTokens: 5 }) },
      { id: 'c', runId, userId },
      { id: 'd', runId: 'foreign', userId: 'other', requestModel: 'private' },
    ]);

    const result = await inspector.inspectConversation(userId, 'chat');
    const page = ConversationInspectionSchema.parse(result);

    assert.equal(page.turns.length, 1);
    assert.equal(page.turns[0].inputContextTokens, 42);
    assert.equal(page.turns[0].historyMessages, 1);
    assert.deepEqual(page.turns[0].versions, versions);
    assert.equal(page.partial, false);
    assert.equal(page.childRuns, 1);
    assert.equal(page.childUsage.estimatedCostMicroUnits, 20);
    assert.equal(page.models.length, 3);
    assert.equal(page.models.find(group => !group.model)?.usage.unpriced, 1);
    assert.equal(page.toolCalls, 2);
    assert.deepEqual(page.usage, {
      reservations: 3, inputTokens: 10, outputTokens: 13, unpriced: 1, missingTokenReports: 1,
      reportedCostMicroUnits: 0, estimatedCostMicroUnits: 20,
    });
    assert.deepEqual(page.turns[0].usage, page.usage);
    assert(!JSON.stringify(result).includes('private'));
    assert.equal(await inspector.inspectConversation('other', 'chat'), null);
    assert.equal(await inspector.inspectConversation(userId, 'chat', child), null);
  });

  it('paginates tied timestamps without mixing chats or guessing missing snapshots', async () => {
    await db('conversations').insert({ id: 'chat', userId });
    const rows = Array.from({ length: 101 }, (_, index) => ({
      id: 'e16087ab-eeaa-496a-be84-' + String(index).padStart(12, '0'),
      conversationId: 'chat', userId, status: 'completed', createdAt: at(10),
    }));
    await db('runs').insert(rows);
    await db('run_execution_snapshots').insert(rows.slice(-2).map((row, index) => ({
      runId: row.id, payload: JSON.stringify({ model: 'model-' + index }),
    })));

    const first = ConversationInspectionSchema.parse(await inspector.inspectConversation(userId, 'chat'));
    assert.equal(first.turns.length, 100);
    assert.equal(first.modelSwitches, 1);
    assert.equal(first.turns[0].inputContextTokens, undefined);
    assert.equal(first.turns[0].versions, undefined);
    assert(first.partial);
    assert.equal(first.nextBefore, rows[1].id);
    const second = await inspector.inspectConversation(userId, 'chat', first.nextBefore);
    assert.deepEqual(second?.turns.map(turn => turn.runId), [rows[0].id]);
    assert.equal(second?.nextBefore, undefined);
    assert.equal(await inspector.inspectConversation(userId, 'chat', runId), null);
  });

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

  it('keeps the first context across both views when older batches are malformed or outside the timeline', async () => {
    await db('conversations').insert({ id: 'chat', userId });
    await db('runs').update({ conversationId: 'chat' });
    await db('run_operation_batches').insert({ id: 'broken', runId, createdAt: at(0), diagnostics: '{' });

    for (let n = 1; n <= 12; n++) {
      await db('run_operation_batches').insert({
        id: String(n), runId, createdAt: at(n), diagnostics: JSON.stringify({
          operations: [], warnings: [], truncated: false,
          context: { firstPreparedInputTokens: n, preparedInputTokens: n + 50 },
        }),
      });
    }

    const page = await inspector.inspectConversation(userId, 'chat');
    const detail = await inspector.inspect(userId, runId);

    assert.equal(page?.turns[0].inputContextTokens, 1);
    assert.equal(detail?.diagnostics?.context?.firstPreparedInputTokens, 1);
    assert.equal(detail?.diagnostics?.context?.preparedInputTokens, 62);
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
