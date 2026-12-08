import { cancellationSignal } from '@temporalio/activity';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { Client, Connection, WorkflowNotFoundError } from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';
import type { Knex } from 'knex';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import type { TemporalProjectionActivities } from '../../application/TemporalProjectionActivities.js';
import type { TemporalProfile } from '../runtime/WorkflowProfiles.js';
import { connectionOptions } from './TemporalConnection.js';
import { TemporalRunFence } from './TemporalRunFence.js';
import { TemporalTeardown } from './TemporalTeardown.js';
import { TemporalAdmission } from './TemporalAdmission.js';

interface Candidate {
  id: string;
  status: string;
  sequence: number;
  createdAt: string;
}
interface DispatchReceipt {
  executionId: string;
  attemptedAt: string;
  admissionNonce: string | null;
  runId: string | null;
  notifiedSequence: number;
  inspectAt: string | null;
}

export async function connectTemporalHost(
  profile: TemporalProfile,
  deploymentId: string,
  db: Knex,
  activities: TemporalProjectionActivities,
  logger?: Pick<LoggerService, 'warn'>,
  workflowsPath = fileURLToPath(
    new URL(import.meta.url.endsWith('.ts') ? './gaiaWorkflow.ts' : './gaiaWorkflow.js', import.meta.url),
  ),
) {
  const options = await connectionOptions(profile);
  const connection = await Connection.connect({ ...options, connectTimeout: 5000 });
  let native: NativeConnection | undefined;
  try {
    native = await NativeConnection.connect(options);
    const client = new Client({ connection, namespace: profile.namespace });
    const fence = new TemporalRunFence(db, client, profile.id, deploymentId, activities);
    const worker = await Worker.create({
      connection: native,
      namespace: profile.namespace,
      taskQueue: profile.taskQueue,
      workflowsPath,
      activities: {
        terminalReceipt: (id: string) => fence.run(id, () => activities.terminalReceipt(id)),
        loadPlan: (id: string) => fence.run(id, () => activities.loadPlan(id)),
        advance: (id: string, node: string) => fence.run(id, () => activities.advance(id, node, cancellationSignal())),
        cancelExecution: (id: string) => fence.run(id, () => activities.cancelExecution(id)),
      },
    });
    return new TemporalHost(profile, deploymentId, db, client, worker, native, connection, fence, logger);
  } catch (error) {
    await native?.close();
    await connection.close();
    throw error;
  }
}

export class TemporalHost {
  private readonly workerTask: Promise<void>;
  private workerFailure?: Error;
  private readonly admission: TemporalAdmission;
  private readonly teardown: TemporalTeardown;

  constructor(
    private readonly profile: TemporalProfile,
    private readonly deploymentId: string,
    private readonly db: Knex,
    private readonly client: Client,
    private readonly worker: Worker,
    private readonly native: NativeConnection,
    private readonly connection: Connection,
    private readonly fence: TemporalRunFence,
    private readonly logger?: Pick<LoggerService, 'warn'>,
  ) {
    this.admission = new TemporalAdmission(client, profile.taskQueue);
    this.teardown = new TemporalTeardown(db, client, this.admission, profile.id, deploymentId);
    this.workerTask = worker.run().catch((error) => {
      this.workerFailure = error;
    });
  }

  async reconcile(): Promise<void> {
    if (this.workerFailure) throw this.workerFailure;
    await this.teardown.sweep();
    const now = new Date().toISOString();
    const rows = await this.db('workflow_executions as execution')
      .leftJoin('workflow_temporal_starts as receipt', 'receipt.executionId', 'execution.id')
      .where({
        'execution.runtimeKind': 'temporal',
        'execution.runtimeDeploymentId': this.deploymentId,
        'execution.runtimeProfile': this.profile.id,
        'execution.runtimeHold': false,
      })
      .whereNotIn('execution.status', ['completed', 'failed', 'cancelled'])
      .where((builder) => builder.whereNull('receipt.retryAfter').orWhere('receipt.retryAfter', '<=', now))
      .where((builder) =>
        builder
          .whereNull('receipt.runId')
          .orWhereNull('receipt.inspectAt')
          .orWhere('receipt.inspectAt', '<=', now)
          .orWhereRaw('?? < ??', ['receipt.notifiedSequence', 'execution.sequence']),
      )
      .orderBy('execution.updatedAt')
      .limit(32)
      .select<Candidate[]>('execution.id', 'execution.status', 'execution.sequence', 'execution.createdAt');
    let failures = 0;
    let lastError: unknown;
    for (const row of rows) {
      try {
        await this.dispatch(row);
      } catch (error) {
        await this.deferDispatch(row.id, error);
        failures++;
        lastError = error;
      }
    }
    if (failures && failures === rows.length) throw lastError;
  }

  private async deferDispatch(id: string, error: unknown): Promise<void> {
    await this.db('workflow_temporal_starts')
      .where({ executionId: id })
      .update({ retryAfter: new Date(Date.now() + 15_000).toISOString() });
    this.logger?.warn('Temporal workflow dispatch deferred', {
      executionId: id,
      profile: this.profile.id,
      category: error instanceof Error ? error.name : 'unknown',
    });
  }

  private async dispatch(row: Candidate): Promise<void> {
    const table = 'workflow_temporal_starts';
    const id = row.id;
    const receipt: DispatchReceipt | undefined = await this.teardown.prepare(
      id,
      randomUUID(),
      new Date().toISOString(),
    );
    if (!receipt) return;
    const remoteId = 'gaia-' + id;
    if (!receipt.runId) {
      const runId = await this.admission.start(receipt);
      if (!runId) {
        await this.fence.holdUnverifiedStart(id);
        return;
      }
      await this.teardown.acknowledge(id, runId);
    }
    if (receipt.runId && (!receipt.inspectAt || Date.parse(receipt.inspectAt) <= Date.now())) {
      if (!(await this.fence.inspect(id, receipt.runId))) return;
    }
    await this.db(table)
      .where({ executionId: id })
      .update({ retryAfter: null, inspectAt: new Date(Date.now() + 60_000).toISOString() });
    if (receipt.notifiedSequence >= row.sequence) return;
    const handle = this.client.workflow.getHandle(remoteId);
    try {
      await handle.signal('gaia.workflow.wake.v1');
    } catch (error) {
      if (!(error instanceof WorkflowNotFoundError)) throw error;
      if (receipt.runId) await this.fence.inspect(id, receipt.runId);
    }
    await this.db(table)
      .where({ executionId: id })
      .where('notifiedSequence', '<', row.sequence)
      .update({ notifiedSequence: row.sequence });
  }

  async stop(): Promise<void> {
    if (this.worker.getState() === 'RUNNING') this.worker.shutdown();
    await this.workerTask;
    await this.native.close();
    await this.connection.close();
  }
}
