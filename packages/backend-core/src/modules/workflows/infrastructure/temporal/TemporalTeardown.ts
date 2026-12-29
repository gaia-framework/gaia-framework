import type { Knex } from 'knex';
import { WorkflowNotFoundError, type Client } from '@temporalio/client';
import type { TemporalAdmission } from './TemporalAdmission.js';

const table = 'workflow_remote_lifecycles';

export class TemporalTeardown {
  constructor(
    private readonly db: Knex,
    private readonly client: Client,
    private readonly admission: TemporalAdmission,
    private readonly profile: string,
    private readonly deploymentId: string,
  ) {}

  async prepare(executionId: string, nonce: string, at: string) {
    return await this.db.transaction(async (trx) => {
      const live = await trx('workflow_executions')
        .where({ id: executionId, runtimeProfile: this.profile, runtimeDeploymentId: this.deploymentId })
        .update({ updatedAt: trx.ref('updatedAt') });
      if (!live) return;
      await trx('workflow_temporal_starts')
        .insert({ executionId, attemptedAt: at, admissionNonce: nonce, notifiedSequence: -1 })
        .onConflict('executionId')
        .ignore();
      const receipt = await trx('workflow_temporal_starts').where({ executionId }).first();
      await trx(table)
        .insert({
          id: executionId,
          executionId,
          profile: this.profile,
          deploymentId: this.deploymentId,
          attemptedAt: receipt.attemptedAt,
          admissionNonce: receipt.admissionNonce,
          runId: receipt.runId,
        })
        .onConflict('id')
        .ignore();
      return receipt;
    });
  }

  async acknowledge(id: string, runId: string) {
    await this.db.transaction(async (trx) => {
      await trx('workflow_temporal_starts').where({ executionId: id }).whereNull('runId').update({ runId });
      await trx(table).where({ id }).whereNull('runId').update({ runId, firstRunKnown: true });
    });
  }

  async sweep() {
    const now = Date.now();
    const rows = await this.db(table)
      .where({ profile: this.profile, deploymentId: this.deploymentId })
      .whereNull('executionId')
      .where((q) => q.whereNull('inspectAfter').orWhere('inspectAfter', '<=', new Date(now).toISOString()))
      .limit(32);
    for (const row of rows) {
      // Defer first: a network outage on one instance must not starve the other detached executions.
      await this.db(table)
        .where({ id: row.id })
        .update({ inspectAfter: new Date(now + 30_000).toISOString() });
      await this.stop(row, now);
    }
  }

  private async firstRun(workflowId: string, knownRunId: string) {
    try {
      const page = await this.client.workflowService.getWorkflowExecutionHistory({
        namespace: this.client.options.namespace,
        execution: { workflowId, runId: knownRunId },
        maximumPageSize: 1,
      });
      return page.history?.events?.[0]?.workflowExecutionStartedEventAttributes?.firstExecutionRunId ?? null;
    } catch (error) {
      // A closed execution's history may already have aged out of service retention.
      if (error instanceof WorkflowNotFoundError || (error as { code?: number })?.code === 5) return null;
      throw error;
    }
  }

  private async stop(
    row: {
      id: string;
      runId: string | null;
      firstRunKnown: boolean;
      attemptedAt: string;
      admissionNonce: string | null;
    },
    now: number,
  ) {
    const workflowId = 'gaia-' + row.id;
    const executionId = row.id;
    // Never start a deleted owner's work. A lost start ACK can be adopted only by nonce and first event.
    const firstRunId = row.firstRunKnown
      ? row.runId
      : row.runId
        ? await this.firstRun(workflowId, row.runId)
        : await this.admission.recover(workflowId, { ...row, executionId });

    if (!firstRunId) {
      // Retain while a concurrent start request may still be in flight.
      if (now - Date.parse(row.attemptedAt) > 24 * 60 * 60 * 1000) await this.db(table).where({ id: row.id }).del();
      return;
    }
    const handle = this.client.workflow.getHandle(workflowId, undefined, { firstExecutionRunId: firstRunId });
    try {
      await handle.terminate('GAIA workflow owner or project deleted');
    } catch (error) {
      if (!(error instanceof WorkflowNotFoundError)) throw error;
    }
    await this.db(table).where({ id: row.id }).whereNull('executionId').del();
  }
}
