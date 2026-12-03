import assert from 'node:assert/strict';
import type { Knex } from 'knex';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { ConfigService } from '@gaia-framework/config';
import type { RunSchedulingPolicy } from '../../../../../src/core/domain/services/runs/RunSchedulingPolicy.js';
import type { RunProcessingLeaseService } from '../../../../../src/core/domain/services/runs/RunProcessingLeaseService.js';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { recoveryTimestampMilliseconds } from './SubagentJoinRecoveryPolicy.ts';

export function isRecoveryDiagnosticsRequest(value: unknown): value is {
  type: 'recoveryDiagnostics'; requestId: string; runId: string; includeQueues?: boolean; repeatDispatch?: boolean;
} {
  return Boolean(value && typeof value === 'object' && 'type' in value && value.type === 'recoveryDiagnostics'
    && 'requestId' in value && typeof value.requestId === 'string' && 'runId' in value && typeof value.runId === 'string'
    && (!('includeQueues' in value) || typeof value.includeQueues === 'boolean')
    && (!('repeatDispatch' in value) || typeof value.repeatDispatch === 'boolean'));
}

export function requestSubagentRecoveryDiagnostics(child: ChildProcess, runId: string, includeQueues = true, repeatDispatch = false)
  : Promise<Awaited<ReturnType<typeof readSubagentRecoveryDiagnostics>>> {
  const requestId = randomUUID();

  return new Promise((done, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      child.off('message', receive);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Fixture recovery diagnostics timed out'));
    }, 10_000);
    const receive = (message: unknown) => {
      if (!message || typeof message !== 'object' || !('requestId' in message) || message.requestId !== requestId) return;

      cleanup();

      if ('result' in message) done(message.result as Awaited<ReturnType<typeof readSubagentRecoveryDiagnostics>>);
      else reject(new Error('error' in message && typeof message.error === 'string' ? message.error : 'Fixture recovery diagnostics unavailable'));
    };

    child.on('message', receive);
    child.send({ type: 'recoveryDiagnostics', requestId, runId, includeQueues, repeatDispatch });
  });
}

/** Keep distributed observations on the ready API while workers replace their IPC handlers. */
export function createSubagentRecoveryReader(api: ChildProcess | undefined, latest: () => ChildProcess) {
  return (runId: string, includeQueues = true, repeatDispatch = false) =>
    requestSubagentRecoveryDiagnostics(api ?? latest(), runId, includeQueues, repeatDispatch);
}

export async function readRunRecoveryMetadata(database: Knex, runId: string) {
  assert(/^[0-9a-f-]{36}$/i.test(runId));
  // Read both sides of the Run completion transaction in the same snapshot.
  return await database.transaction(trx => readRecoverySnapshot(trx, runId),
    database.client.config.client === 'pg' ? { isolationLevel: 'repeatable read' } : {});
}

async function readRecoverySnapshot(database: Knex.Transaction, runId: string) {
  const row = await database('runs').where({ id: runId })
    .first('id', 'status', 'statusDetail', 'engineExecutionId', 'updatedAt', 'completedAt');
  const run = row ? {
    ...row,
    completedAt: row.completedAt == null ? null : recoveryTimestampMilliseconds(row.completedAt)
  } : undefined;
  const lease = await database('run_processing_leases').where({ runId })
    .first('ownerId', 'expiresAt', 'lastRenewedAt');
  const checkpointRow = await database('run_approval_checkpoints').where({ runId }).orderBy('createdAt', 'desc')
    .first('id', 'kind', 'status', 'provider', 'baseMessageCount', 'createdAt', 'updatedAt', 'consumedAt', 'durableExecution', 'toolCalls');
  const checkpoint = checkpointRow ? sanitizedCheckpoint(checkpointRow) : undefined;
  const root = await database('subagent_roots').where({ rootRunId: runId })
    .first('rootRunId', 'maxConcurrent', 'activeCount', 'totalCount', 'admissionCount');

  return { run, lease, checkpoint, root };
}

function sanitizedCheckpoint(row: Record<string, unknown>): Record<string, unknown> & {
  durableExecution: boolean;
  toolOutcomes: Array<{ providerCallId: unknown; toolName: unknown; executionStatus: unknown; hasOutput: boolean }>;
} {
  const { toolCalls, durableExecution, ...metadata } = row;
  const calls: unknown = typeof toolCalls === 'string' ? JSON.parse(toolCalls) : toolCalls;

  assert(Array.isArray(calls), 'Checkpoint tool metadata must be an array');

  return {
    ...metadata,
    durableExecution: durableExecution === true || durableExecution === 1,
    toolOutcomes: calls.map((call: Record<string, unknown>) => ({
      providerCallId: call.providerCallId,
      toolName: call.toolName,
      executionStatus: call.executionStatus,
      hasOutput: call.output !== undefined && call.output !== null
    }))
  };
}

async function readQueueJob(runId: string, redisUrl: URL, configuration: ReturnType<RunSchedulingPolicy['listWorkerQueues']>[number], repeatDispatch: boolean) {
  const client = new Redis({ host: redisUrl.hostname, port: Number(redisUrl.port), maxRetriesPerRequest: 1 });
  const queue = new Queue(configuration.queueName, {
    prefix: configuration.queuePrefix,
    connection: client,
    skipMetasUpdate: true,
  });

  try {
    const job = await queue.getJob(runId);

    if (!job) return { dispatchClass: configuration.dispatchClass, queueName: configuration.queueName, state: 'absent' };

    let duplicateDeliveries = 0;

    if (repeatDispatch && await job.getState() === 'active') {
      for (let index = 0; index < 2; index++) {
        const duplicate = await queue.add(job.name, job.data, { jobId: `${runId}-duplicate-${randomUUID()}` });
        const deadline = Date.now() + 5000;

        while (await duplicate.getState() !== 'completed' && Date.now() < deadline)
          await delay(50);

        assert.equal(await duplicate.getState(), 'completed', 'The ordinary worker must consume the duplicate delivery');
        await duplicate.remove();
        duplicateDeliveries++;
      }
    }

    const [state, lockTtlMs, stalledCheckTtlMs, stalledMembership, stalledCounter] = await Promise.all([
      job.getState(), client.pttl(queue.toKey(`${runId}:lock`)), client.pttl(queue.toKey('stalled-check')),
      client.sismember(queue.toKey('stalled'), runId), client.hget(queue.toKey(runId), 'stc'),
    ]);

    return {
      dispatchClass: configuration.dispatchClass,
      queueName: configuration.queueName,
      state,
      duplicateDeliveries,
      lockTtlMs,
      stalledCheckTtlMs,
      stalledMembership,
      stalledCounter,
      attemptsMade: job.attemptsMade,
      timestamp: job.timestamp,
      processedOn: job.processedOn,
      finishedOn: job.finishedOn
    };
  } finally {
    await queue.close();
    await client.quit();
  }
}

/** Metadata from the existing disposable worker only; never includes snapshot input or opaque continuation data. */
export async function readSubagentRecoveryDiagnostics(runId: string, dependencies: {
  database: Knex;
  config: ConfigService;
  scheduling: Pick<RunSchedulingPolicy, 'listWorkerQueues'>;
  leaseService?: Pick<RunProcessingLeaseService, 'getLeaseDurationMs'>;
}, includeQueues = true, repeatDispatch = false) {
  const metadata = await readRunRecoveryMetadata(dependencies.database, runId);
  const { config } = dependencies;
  const jobs = [];

  if (includeQueues && config.getString('queues.defaultProvider') === 'bullmq') {
    const redisUrl = new URL(config.getString('cache.redis.url'));

    assert(redisUrl.protocol === 'redis:' && redisUrl.hostname === '127.0.0.1' && redisUrl.port);

    for (const configuration of dependencies.scheduling.listWorkerQueues())
      jobs.push(await readQueueJob(runId, redisUrl, configuration, repeatDispatch));
  }

  return {
    at: new Date().toISOString(),
    ...metadata,
    jobs,
    runtime: {
      deploymentMode: config.getString('runtime.deploymentMode'),
      processRole: config.getString('runtime.processRole'),
      databaseType: config.getString('database.type'),
      queueProvider: config.getString('queues.defaultProvider'),
      recoveryEnabled: config.getBoolean('queues.registry.runs.recovery.enabled'),
      workspaceEnabled: config.getOptionalBoolean('workspace-executor.enabled') ?? false,
      durableWorkspaceEnabled: config.getOptionalBoolean('workspace-executor.durable.enabled') ?? false
    },
    leaseDurationMs: dependencies.leaseService?.getLeaseDurationMs() ?? config.getOptionalNumber('queues.registry.runs.leaseDurationMs') ?? 60_000,
    recoveryIntervalMs: config.getOptionalNumber('queues.registry.runs.recovery.intervalMs') ?? 30_000
  };
}
