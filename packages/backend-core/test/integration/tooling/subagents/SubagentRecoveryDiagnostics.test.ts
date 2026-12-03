import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ChildProcess } from 'node:child_process';
import knex, { type Knex } from 'knex';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { createSubagentRecoveryReader, isRecoveryDiagnosticsRequest, readRunRecoveryMetadata, readSubagentRecoveryDiagnostics } from '../../subagents/support/diagnostics/SubagentRecoveryDiagnostics.ts';

describe('Sanitized claimed join recovery diagnostics', () => {
  let database: Knex;
  const runId = randomUUID();

  beforeEach(async () => {
    database = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await database.schema.createTable('runs', table => {
      table.string('id');
      table.string('status');
      table.string('statusDetail');
      table.string('engineExecutionId');
      table.timestamp('updatedAt');
      table.timestamp('completedAt');
      table.string('privateInput');
    });
    await database.schema.createTable('run_processing_leases', table => {
      table.string('runId');
      table.string('ownerId');
      table.timestamp('expiresAt');
      table.timestamp('lastRenewedAt');
    });
    await database.schema.createTable('run_approval_checkpoints', table => {
      table.string('id');
      table.string('runId');
      table.string('kind');
      table.string('status');
      table.string('provider');
      table.integer('baseMessageCount');
      table.timestamp('createdAt');
      table.timestamp('updatedAt');
      table.timestamp('consumedAt');
      table.string('continuationDelta');
      table.boolean('durableExecution');
      table.text('toolCalls');
    });
    await database.schema.createTable('subagent_roots', table => {
      table.string('rootRunId');
      table.integer('maxConcurrent');
      table.integer('activeCount');
      table.integer('totalCount');
      table.integer('admissionCount');
      table.string('privateInput');
    });
    await database('runs').insert({
      id: runId,
      status: 'running',
      statusDetail: 'waiting_for_subagents',
      engineExecutionId: 'bullmq:recovery:run-jobs-recovery:fixture',
      privateInput: 'never-return-prompt'
    });
    await database('run_processing_leases').insert({ runId, ownerId: 'fixture-worker', expiresAt: 1234, lastRenewedAt: 1000 });
    await database('run_approval_checkpoints').insert({
      id: randomUUID(),
      runId,
      kind: 'subagent_join',
      status: 'executing',
      provider: 'synthetic-provider',
      baseMessageCount: 3,
      createdAt: 1000,
      continuationDelta: 'never-return-provider-opaque-state',
      durableExecution: true,
      toolCalls: JSON.stringify([{
        providerCallId: 'spawn-alpha',
        toolName: 'subagent_spawn',
        executionStatus: 'succeeded',
        output: { private: 'never-return-tool-output' },
        toolArguments: { private: 'never-return-tool-arguments' }
      }])
    });
    await database('subagent_roots').insert({
      rootRunId: runId,
      maxConcurrent: 10,
      activeCount: 10,
      totalCount: 10,
      admissionCount: 10,
      privateInput: 'never-return-root-input'
    });
  });

  afterEach(async () => {
    await database.destroy();
    sinon.restore();
  });

  it('reads only metadata for the exact Run and excludes prompts and opaque continuation state', async () => {
    const result = await readRunRecoveryMetadata(database, runId);

    assert.equal(result.run.statusDetail, 'waiting_for_subagents');
    assert.equal(result.run.engineExecutionId, 'bullmq:recovery:run-jobs-recovery:fixture');
    assert.equal(result.lease.expiresAt, 1234);
    assert(result.checkpoint);
    assert.equal(result.checkpoint.kind, 'subagent_join');
    assert.equal(result.checkpoint.status, 'executing');
    assert.equal(result.checkpoint.durableExecution, true);
    assert.deepEqual(result.checkpoint.toolOutcomes, [{
      providerCallId: 'spawn-alpha',
      toolName: 'subagent_spawn',
      executionStatus: 'succeeded',
      hasOutput: true
    }]);
    assert.deepEqual(result.root, { rootRunId: runId, maxConcurrent: 10, activeCount: 10, totalCount: 10, admissionCount: 10 });
    assert(!JSON.stringify(result).includes('never-return'));
    assert.deepEqual(await readRunRecoveryMetadata(database, randomUUID()), { run: undefined, lease: undefined, checkpoint: undefined, root: undefined });
    await assert.rejects(readRunRecoveryMetadata(database, "' OR 1=1 --"));
  });

  it('exposes the actual SQLite completion time as an exact epoch without private fields', async () => {
    const completedAt = new Date('2026-10-25T23:28:58.390Z');

    await database('runs').where({ id: runId }).update({ status: 'completed', completedAt });
    const result = await readRunRecoveryMetadata(database, runId);

    assert.equal(result.run.completedAt, completedAt.getTime());
    assert(!JSON.stringify(result).includes('never-return'));
  });

  it('rejects invalid stored completion timestamps instead of coercing them', async () => {
    await database('runs').where({ id: runId }).update({ completedAt: 'invalid' });
    await assert.rejects(readRunRecoveryMetadata(database, runId), /Invalid persisted completion timestamp/);
  });

  it('reports effective runtime settings without assuming the application defaults', async () => {
    const config = sinon.createStubInstance(ConfigService);

    config.getString.withArgs('queues.defaultProvider').returns('memory');
    config.getString.withArgs('runtime.deploymentMode').returns('standalone');
    config.getString.withArgs('runtime.processRole').returns('combined');
    config.getString.withArgs('database.type').returns('sqlite');
    config.getBoolean.withArgs('queues.registry.runs.recovery.enabled').returns(true);
    config.getOptionalBoolean.withArgs('workspace-executor.enabled').returns(true);
    config.getOptionalBoolean.withArgs('workspace-executor.durable.enabled').returns(true);
    config.getOptionalNumber.withArgs('queues.registry.runs.leaseDurationMs').returns(3000);
    config.getOptionalNumber.withArgs('queues.registry.runs.recovery.intervalMs').returns(500);

    const result = await readSubagentRecoveryDiagnostics(runId, { database, config, scheduling: { listWorkerQueues: () => [] } });

    assert.equal(result.leaseDurationMs, 3000);
    assert.equal(result.recoveryIntervalMs, 500);
    assert.deepEqual(result.runtime, {
      deploymentMode: 'standalone',
      processRole: 'combined',
      databaseType: 'sqlite',
      queueProvider: 'memory',
      recoveryEnabled: true,
      workspaceEnabled: true,
      durableWorkspaceEnabled: true
    });
    assert.deepEqual(result.jobs, []);
    assert(!JSON.stringify(result).includes('never-return'));
  });

  it('reports missing and separately disabled durable workspace support faithfully', async () => {
    const config = sinon.createStubInstance(ConfigService);
    const read = () => readSubagentRecoveryDiagnostics(runId, { database, config, scheduling: { listWorkerQueues: () => [] } }, false);
    const missing = await read();

    assert.equal(missing.runtime.workspaceEnabled, false);
    assert.equal(missing.runtime.durableWorkspaceEnabled, false);
    config.getOptionalBoolean.withArgs('workspace-executor.enabled').returns(true);
    config.getOptionalBoolean.withArgs('workspace-executor.durable.enabled').returns(false);
    const ordinaryOnly = await read();

    assert.equal(ordinaryOnly.runtime.workspaceEnabled, true);
    assert.equal(ordinaryOnly.runtime.durableWorkspaceEnabled, false);
  });

  it('rejects non-disposable Redis destinations before opening a queue client', async () => {
    const config = sinon.createStubInstance(ConfigService);

    config.getString.withArgs('queues.defaultProvider').returns('bullmq');
    config.getString.withArgs('cache.redis.url').returns('redis://external.example:6379');

    await assert.rejects(readSubagentRecoveryDiagnostics(runId, { database, config, scheduling: { listWorkerQueues: () => [] } }));
  });

  it('reports the effective lease service and actual worker recovery default when overrides are absent', async () => {
    const config = sinon.createStubInstance(ConfigService);
    const result = await readSubagentRecoveryDiagnostics(runId, {
      database,
      config,
      leaseService: { getLeaseDurationMs: () => 60_000 },
      scheduling: { listWorkerQueues: () => [] }
    }, false);

    assert.equal(result.leaseDurationMs, 60_000);
    assert.equal(result.recoveryIntervalMs, 30_000);
  });

  it('polls durable checkpoint state without querying queue state or connection settings', async () => {
    const config = sinon.createStubInstance(ConfigService);
    const listWorkerQueues = sinon.stub().throws(new Error('Queue inspection must not run'));

    const result = await readSubagentRecoveryDiagnostics(runId, { database, config, scheduling: { listWorkerQueues } }, false);

    assert(result.checkpoint);
    assert.equal(result.checkpoint.status, 'executing');
    assert.deepEqual(result.jobs, []);
    sinon.assert.neverCalledWith(config.getString, 'cache.redis.url');
    sinon.assert.notCalled(listWorkerQueues);
  });

  it('recognizes only the maintained metadata IPC command', () => {
    assert.equal(isRecoveryDiagnosticsRequest({ type: 'recoveryDiagnostics', requestId: 'request', runId }), true);
    assert.equal(isRecoveryDiagnosticsRequest({ type: 'voiceAdmission', requestId: 'request', runId }), false);
    assert.equal(isRecoveryDiagnosticsRequest({ type: 'recoveryDiagnostics', requestId: 42, runId }), false);
    assert.equal(isRecoveryDiagnosticsRequest({ type: 'recoveryDiagnostics', requestId: 'request', runId, includeQueues: false }), true);
    assert.equal(isRecoveryDiagnosticsRequest({ type: 'recoveryDiagnostics', requestId: 'request', runId, includeQueues: 'false' }), false);
    assert.equal(isRecoveryDiagnosticsRequest(null), false);
  });

  it('keeps reads on the ready API while a replacement worker has no IPC handler', async () => {
    const api = new ChildProcess();
    const oldWorker = new ChildProcess();
    const replacement = new ChildProcess();
    const apiSend = installReply(api, 'api');
    const replacementSend = sinon.spy(() => true);

    Object.defineProperty(replacement, 'send', { value: replacementSend });
    let latest = oldWorker;
    const read = createSubagentRecoveryReader(api, () => latest);

    latest = replacement;
    assert.equal((await read(runId, false)).at, 'api');
    sinon.assert.calledOnce(apiSend);
    sinon.assert.notCalled(replacementSend);
    assert.equal(api.listenerCount('message'), 0);
  });

  it('uses the current ready combined process after standalone replacement', async () => {
    const previous = new ChildProcess();
    const replacement = new ChildProcess();
    const send = installReply(replacement, 'replacement');
    let latest = previous;
    const read = createSubagentRecoveryReader(undefined, () => latest);

    latest = replacement;
    assert.equal((await read(runId, false)).at, 'replacement');
    sinon.assert.calledOnce(send);
  });
});

function installReply(child: ChildProcess, at: string) {
  const send = sinon.spy((message: unknown) => {
    assert(isRecoveryDiagnosticsRequest(message));
    queueMicrotask(() => child.emit('message', { requestId: message.requestId, result: { at } }));

    return true;
  });

  Object.defineProperty(child, 'send', { value: send });

  return send;
}
