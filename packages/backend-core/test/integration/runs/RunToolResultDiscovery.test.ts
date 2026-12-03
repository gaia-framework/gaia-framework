import assert from 'node:assert/strict';
import createKnex, { type Knex } from 'knex';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { up as approvals } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20260427120000_create_run_approvals_tables.js';
import { up as durable } from '../../../src/core/infrastructure/persistence/db/knex/migrations/runs/20261019001000_add_run_continuations.js';
import type { RunToolCallCheckpoint } from '../../../src/core/domain/models/runs/RunApproval.js';
import type { RunToolResultListPage } from '../../../src/core/domain/models/runs/RunToolResultDiscovery.js';
import { KnexRunApprovalDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexRunApprovalDao.js';
import { RunApprovalRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/runs/RunApprovalRepositoryImpl.js';
import { RunRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/runs/RunRepositoryImpl.js';
import { KnexMediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { DefaultRunApprovalService } from '../../../src/core/infrastructure/services/runs/approval/DefaultRunApprovalService.js';
import { ToolRegistry } from '../../../src/core/infrastructure/ai/tools/registry/ToolRegistry.js';
import { RunToolResultTool } from '../../../src/core/infrastructure/ai/tools/implementations/run-results/RunToolResultTool.js';

describe('Persisted current-Run result discovery', () => {
  const sandbox = sinon.createSandbox();
  let db: Knex;
  let dao: KnexRunApprovalDao;
  let service: DefaultRunApprovalService;
  let tool: RunToolResultTool;
  const context = { runId: 'run-1', userId: 'owner', execution: { durable: true, maxToolCallRounds: null } };

  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('runs', table => { table.string('id').primary(); table.string('userId').notNullable(); });
    await db('runs').insert([{ id: 'run-1', userId: 'owner' }, { id: 'run-2', userId: 'other' }]);
    await approvals(db);
    await durable(db);
    dao = new KnexRunApprovalDao(db, sandbox.createStubInstance(KnexMediaReferenceRecorder));
    const runs = sandbox.createStubInstance(RunRepositoryImpl);
    runs.getById.callsFake(async id => {
      const row = await db('runs').where({ id }).first();

      return row ? { id, userId: row.userId, conversationId: 'conversation', triggerMessageId: 'trigger',
        status: 'running', engineType: 'native', createdAt: new Date(0), updatedAt: new Date(0) } : null;
    });
    service = new DefaultRunApprovalService(
      sandbox.createStubInstance(ConfigService), new RunApprovalRepositoryImpl(dao), sandbox.createStubInstance(ToolRegistry),
      { resolveStructuredMedia: async (value: unknown) => value } as never, undefined, undefined, undefined, undefined, runs,
    );
    tool = new RunToolResultTool(service.getOwnedToolResultForDelivery.bind(service), service.listOwnedToolResults.bind(service));
  });

  afterEach(async () => { sandbox.restore(); await db.destroy(); });

  function call(id: string, executionStatus: RunToolCallCheckpoint['executionStatus'] = 'succeeded'): RunToolCallCheckpoint {
    return { providerCallId: id, toolName: `tool-${id}`, executionStatus, toolArguments: { private: 'arguments' },
      toolArgumentsHash: 'hash', approvalRequired: false, approvalStatus: 'not_required', output: { exact: `original-${id}-🙂` } };
  }

  async function checkpoint(id: string, calls: RunToolCallCheckpoint[], runId = 'run-1', durableExecution = true) {
    await db('run_approval_checkpoints').insert({
      id, runId, approvalRequestId: 'none', provider: 'chat_completions',
      status: calls.some(item => item.executionStatus === 'pending' || item.executionStatus === 'executing') ? 'executing' : 'consumed',
      baseSnapshotRunId: runId, baseMessageCount: 0, continuationDelta: JSON.stringify([{ private: 'continuation' }]),
      toolCalls: JSON.stringify(calls), durableExecution, createdAt: new Date('2026-10-20T12:00:00Z'), updatedAt: new Date(),
    });
  }

  async function list(cursor?: string, limit = 2): Promise<RunToolResultListPage> {
    const result = await tool.list({ cursor, limit }, 'owner', context);
    assert.ok('results' in result);

    return result;
  }

  it('paginates tied checkpoint timestamps and call offsets and reads exact originals from a discovered reference', async () => {
    await checkpoint('a', [call('a1'), call('a2'), call('a3')]);
    await checkpoint('b', [call('b1', 'failed'), call('b2', 'skipped'), call('pending', 'executing')]);
    await checkpoint('c-private', [call('private')], 'run-2');
    await checkpoint('d-not-durable', [call('legacy')], 'run-1', false);
    const first = await list();
    assert.deepEqual(first.results.map(result => result.providerCallId), ['a1', 'a2']);
    assert.ok(first.nextCursor);
    // A list invocation may persist another checkpoint. The existing listing must not chase it.
    await checkpoint('z-new', [call('new')]);
    const second = await list(first.nextCursor);
    const third = await list(second.nextCursor);
    assert.deepEqual(second.results.map(result => result.providerCallId), ['a3', 'b1']);
    assert.deepEqual(third.results.map(result => result.providerCallId), ['b2']);
    assert.equal(third.nextCursor, undefined);
    assert.ok(!JSON.stringify([first, second, third]).includes('private'));
    assert.ok(!JSON.stringify([first, second, third]).includes('original-'));
    assert.deepEqual(Object.keys(first.results[0]).sort(), ['checkpointId', 'executionStatus', 'providerCallId', 'runId', 'toolName']);
    const found = second.results[0];
    const original = await tool.read(found, 'owner', context);
    assert.ok('content' in original);
    assert.deepEqual(JSON.parse(original.content), { exact: 'original-a3-🙂' });
    const fresh = await list(undefined, 50);
    assert.equal(fresh.results.at(-1)?.providerCallId, 'new');
  });

  it('advances across bounded empty checkpoints and pending call slices without looping or exposing them', async () => {
    for (let index = 0; index < 21; index++) await checkpoint(`a${String(index).padStart(2, '0')}`, []);
    await checkpoint('b', [...Array.from({ length: 205 }, (_, index) => call(`pending-${index}`, 'pending')), call('last')]);
    const queries: string[] = [];
    const capture = ({ sql }: { sql: string }) => queries.push(sql);
    db.on('query', capture);
    const first = await list();
    const second = await list(first.nextCursor);
    const third = await list(second.nextCursor);
    db.off('query', capture);
    assert.deepEqual(first.results, []);
    assert.deepEqual(second.results, []);
    assert.ok(first.nextCursor && second.nextCursor && first.nextCursor !== second.nextCursor);
    assert.deepEqual(third.results.map(result => result.providerCallId), ['last']);
    assert.equal(third.nextCursor, undefined);
    const checkpointReads = queries.filter(sql => sql.startsWith('select') && sql.includes('checkpoint'));
    assert.equal(checkpointReads.length, 6, 'One bounded watermark lookup and one checkpoint page per call');
    assert.ok(checkpointReads.every(sql => sql.includes('limit')));
    assert.ok(checkpointReads.every(sql => !sql.includes('continuationDelta')));
    assert.ok(checkpointReads.every(sql => sql.includes('userId')));
  });

  it('makes unknown, foreign and unauthorized cursors unavailable and keeps persistence owner scoped', async () => {
    await checkpoint('a', [call('a1'), call('a2')]);
    await checkpoint('private', [call('secret')], 'run-2');
    const first = await list(undefined, 1);
    assert.ok(first.nextCursor);
    const valid = JSON.parse(Buffer.from(first.nextCursor, 'base64url').toString('utf8')) as Record<string, unknown>;
    const unavailable = { error: 'tool_result_unavailable' };

    for (const mutation of [{ checkpointId: 'missing' }, { checkpointId: 'private' }, { throughCheckpointId: 'private' },
      { throughCheckpointId: 'missing' }, { runId: 'run-2' }, { callOffset: 3 }]) {
      const cursor = Buffer.from(JSON.stringify({ ...valid, ...mutation })).toString('base64url');
      assert.deepEqual(await tool.list({ cursor }, 'owner', context), unavailable);
    }

    assert.equal(await service.listOwnedToolResults('run-1', 'other', { cursor: first.nextCursor }), null);
    assert.equal(await service.listOwnedToolResults('unknown', 'owner', {}), null);
    assert.deepEqual(await dao.listOwnedToolResultCheckpoints('run-1', 'other'), { throughCheckpointId: null, checkpoints: [] });
    assert.equal(await service.getOwnedToolResult('run-1', 'owner', 'private', 'secret'), null);
    assert.deepEqual(await tool.list({ cursor: first.nextCursor }, 'other', context), unavailable);
  });
});
