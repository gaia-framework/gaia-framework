import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import knex from 'knex';
import { longevitySqlBoolean, readLongevityMetadata } from '../../subagents/support/longevity/SubagentLongevityDiagnostics.ts';
import { longevityTimestampMs } from '../../subagents/support/longevity/SubagentLongevityTimestamp.ts';

describe('Exact durable longevity SQL diagnostics', () => {
  it('compares actual SQLite epoch lease renewal timestamps with Date and ISO representations exactly', async () => {
    const epoch = 1_792_790_911_830;

    for (const value of [epoch, new Date(epoch), new Date(epoch).toISOString(), '2026-10-23T21:28:31.830+00:00'])
      assert.equal(longevityTimestampMs(value), epoch);

    for (const invalid of [String(epoch), '10/23/2026', '2026-10-23T21:28:31.830', '2026-02-30T00:00:00Z',
      '2026-10-23T24:00:00Z', '2026-10-23T21:60:00Z', '2026-10-23T21:28:31+24:00', NaN, Infinity, 1.5, null, undefined, new Date(NaN)])
      assert.throws(() => longevityTimestampMs(invalid));

    const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });

    try {
      await db.schema.createTable('run_processing_leases', table => {
        table.string('runId');
        table.timestamp('lastRenewedAt');
      });
      await db('run_processing_leases').insert({ runId: 'same-owner', lastRenewedAt: new Date(epoch) });
      const before = (await db('run_processing_leases').first()).lastRenewedAt;

      assert.equal(typeof before, 'number');
      assert.equal(longevityTimestampMs(before), epoch);
      await db('run_processing_leases').update({ lastRenewedAt: new Date(epoch + 20_000) });
      const after = (await db('run_processing_leases').first()).lastRenewedAt;

      assert(longevityTimestampMs(after) > longevityTimestampMs(before));
    } finally {
      await db.destroy();
    }
  });
  it('accepts only native PostgreSQL booleans and exact SQLite zero or one', () => {
    for (const value of [true, 1])
      assert.equal(longevitySqlBoolean(value), true);

    for (const value of [false, 0])
      assert.equal(longevitySqlBoolean(value), false);

    for (const value of ['true', 'false', '1', '0', '', null, undefined, 2, -1, NaN, {}, []])
      assert.throws(() => longevitySqlBoolean(value));
  });

  it('normalizes actual SQLite workspace, checkpoint and publication flags at the metadata boundary', async () => {
    const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    const runId = randomUUID();
    const columns = {
      run_execution_snapshots: ['runId', 'payload'],
      run_continuations: ['runId', 'state'],
      run_approval_checkpoints: ['runId', 'id', 'kind', 'status', 'durableExecution', 'toolCalls', 'createdAt'],
      subagent_reports: ['parentRunId', 'id', 'childRunId', 'sequence', 'deliveredBy', 'published', 'createdAt'],
      subagent_report_receipts: ['parentRunId', 'receiptId', 'reportIds'],
      tool_invocations: ['runId', 'id', 'functionName', 'status', 'providerRefs'],
      run_events: ['runId', 'id', 'sequence', 'type'],
      runs: ['id', 'rootRunId'],
      subagent_roots: ['rootRunId', 'deadlineAt', 'modelRequestCount', 'reservedInputTokens', 'reservedOutputTokens', 'activeCount', 'admissionCount'],
      workspace_runs: ['parentRunId', 'id', 'runnerId', 'durable', 'generation', 'storageId'],
    };

    try {
      for (const [name, fields] of Object.entries(columns))
        await db.schema.createTable(name, table => {
          for (const field of fields) {
            if (['durable', 'durableExecution', 'published'].includes(field)) table.boolean(field).notNullable();
            else if (field === 'generation') table.integer(field);
            else table.text(field);
          }
        });

      await db('workspace_runs').insert({ parentRunId: runId, id: randomUUID(), durable: true, generation: 2 });
      await db('run_approval_checkpoints').insert({ runId, id: randomUUID(), durableExecution: true, toolCalls: '[]' });
      await db('subagent_reports').insert({ parentRunId: runId, id: randomUUID(), published: true });
      assert.equal((await db('workspace_runs').first('durable')).durable, 1);
      const active = await readLongevityMetadata(db, runId);

      assert.equal(active.workspaces[0].durable, true);
      assert.equal(active.workspaces[0].generation, 2);
      assert.equal(active.checkpoints[0].durableExecution, true);
      assert.equal(active.reports[0].published, true);
      await db('workspace_runs').update({ durable: false });
      await db('run_approval_checkpoints').update({ durableExecution: false });
      await db('subagent_reports').update({ published: false });
      const inactive = await readLongevityMetadata(db, runId);

      assert.equal(inactive.workspaces[0].durable, false);
      assert.equal(inactive.checkpoints[0].durableExecution, false);
      assert.equal(inactive.reports[0].published, false);
      await db('workspace_runs').update({ durable: 'false' });
      await assert.rejects(readLongevityMetadata(db, runId), /exact PostgreSQL\/SQLite boolean/);
    } finally {
      await db.destroy();
    }
  });
});
