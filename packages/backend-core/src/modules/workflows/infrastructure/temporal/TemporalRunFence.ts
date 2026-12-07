import { ApplicationFailure } from '@temporalio/common';
import { activityInfo, heartbeat } from '@temporalio/activity';
import { WorkflowNotFoundError, type Client } from '@temporalio/client';
import type { Knex } from 'knex';
import type { TemporalProjectionActivities } from '../../application/TemporalProjectionActivities.js';

/** Compare the admitted GAIA execution with the service history before executing any GAIA activity. */
export class TemporalRunFence {
  constructor(
    private readonly db: Knex,
    private readonly client: Client,
    private readonly profileId: string,
    private readonly deploymentId: string,
    private readonly activities: TemporalProjectionActivities,
  ) {}

  async run<T>(id: string, work: () => Promise<T>): Promise<T> {
    const remote = activityInfo().workflowExecution;
    if (!remote || remote.workflowId !== 'gaia-' + id) throw new Error('Unrecognized Temporal workflow identity');
    const row = await this.db('workflow_executions as e')
      .join('workflow_temporal_starts as r', 'e.id', 'r.executionId')
      .where({ 'e.id': id, 'e.runtimeProfile': this.profileId, 'e.runtimeDeploymentId': this.deploymentId })
      .first('r.runId', 'e.runtimeHold');
    if (!row) {
      const detached = await this.db('workflow_remote_lifecycles')
        .where({ id, profile: this.profileId, deploymentId: this.deploymentId })
        .whereNull('executionId')
        .first('id');
      if (detached)
        throw ApplicationFailure.nonRetryable('GAIA workflow ownership was deleted', 'WorkflowOwnershipDeleted');
    }
    if (!row?.runId) throw new Error('Awaiting the admitted workflow start receipt');
    if (row.runtimeHold) throw new Error('Workflow requires runtime reconciliation');
    if (row.runId !== remote.runId) await this.checkSuccessor(id, row.runId, remote.runId);
    heartbeat();
    const timer = setInterval(() => heartbeat(), 5000);
    timer.unref();
    try {
      return await work();
    } finally {
      clearInterval(timer);
    }
  }

  async holdUnverifiedStart(id: string): Promise<void> {
    await this.activities.hold(id, 'temporal_unverified_start');
  }

  async inspect(id: string, expected: string): Promise<boolean> {
    const handle = this.client.workflow.getHandle('gaia-' + id);
    try {
      const current = await handle.describe();
      if (current.runId !== expected) await this.checkSuccessor(id, expected, current.runId);
      if (current.status.name === 'RUNNING') return true;
      if (current.status.name === 'COMPLETED') {
        const pinned = this.client.workflow.getHandle('gaia-' + id, current.runId, { followRuns: false });
        if (await this.activities.repairTerminal(id, await pinned.result())) return false;
      }
      await this.activities.hold(id, 'temporal_service_' + current.status.name.toLowerCase());
    } catch (error) {
      if (!(error instanceof WorkflowNotFoundError)) throw error;
      await this.activities.hold(id, 'temporal_history_unavailable');
    }
    return false;
  }

  private async checkSuccessor(id: string, expected: string, candidate: string): Promise<void> {
    const workflowId = 'gaia-' + id;
    // A legitimate Continue-As-New names its successor in the closing event of the receipted run.
    let next: string | undefined | null = expected;
    for (let generation = 0; next && next !== candidate && generation < 128; generation++)
      next = await this.successor(workflowId, next);
    if (next !== candidate) {
      const current = await this.client.workflow.getHandle(workflowId).describe();
      if (current.runId === candidate) await this.activities.hold(id, 'temporal_unexpected_run');
      throw new Error('Unexpected Temporal run identity');
    }
    await this.db('workflow_temporal_starts').where({ executionId: id, runId: expected }).update({ runId: candidate });
  }
  private async successor(workflowId: string, runId: string): Promise<string | null | undefined> {
    const history = await this.client.workflowService.getWorkflowExecutionHistory({
      namespace: this.client.options.namespace,
      execution: { workflowId, runId },
      historyEventFilterType: 2,
    });
    return history.history?.events?.at(-1)?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId;
  }
}
