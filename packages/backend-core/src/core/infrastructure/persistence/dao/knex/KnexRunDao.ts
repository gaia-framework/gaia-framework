import { readVoiceProposalSource } from '../../repositories/voice/VoiceProposalSource.js';
import type { VoiceFirstToolProposal } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { consumeCompletedRunCheckpoints } from './CompletedRunCheckpoints.js';
import { assertRunProjectAssignment } from './RunProjectAssignment.js';
import type { Message } from '../../../../domain/models/messages/Message.js';
import type { MessageDao } from '../MessageDao.js';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { RunDao } from '../RunDao.js';

type DatabaseTimestamp = string | number | Date;
import { Run } from '../../../../domain/models/runs/Run.js';
import { StaleInterruptedRunQuery, type OwnedRunState, type RunDispatchStateUpdate } from '../../../../domain/ports/repositories/runs/RunRepository.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import CoreTypes from '../../../di/types.js';
import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';
import { RunExecutionLeaseLostError } from '../../../../domain/errors/RunExecutionLeaseLostError.js';
import { assertRunLeaseOwnership } from './RunExecutionFence.js';
import type {
  MediaReferenceOwnerType,
  MediaReferenceRecorder,
} from '../../repositories/media/KnexMediaReferenceRecorder.js';

@injectable()
export class KnexRunDao implements RunDao {
  private readonly terminalStatuses = ["completed", "failed", "cancelled"];
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
    @inject(CoreTypes.MediaReferenceRecorder)
    private readonly mediaReferenceRecorder: MediaReferenceRecorder,
    @inject(CoreTypes.MessageDao) private readonly messages?: MessageDao,
  ) {
    this.knexClient = knexClient;
  }

  async save(run: Run): Promise<Run> {
    await this.knexClient.transaction(async transaction => {
      await assertRunProjectAssignment(transaction, run);

      await transaction('runs').insert(run);
    });

    return run;
  }

  async saveWithVoiceProposal(run: Run, sessionId: string, proposal: VoiceFirstToolProposal): Promise<Run> {
    return this.knexClient.transaction(async trx => {
      await assertRunProjectAssignment(trx, run);
      const source = await readVoiceProposalSource(trx, sessionId, run.userId, proposal);
      if (!source.current || source.session?.conversationId !== run.conversationId || proposal.runId !== run.id || proposal.messageId !== run.triggerMessageId)
        throw new AppError(409, 'The reviewed voice input changed.', { code: 'voice_input_changed' });
      await trx('runs').insert(run);

      return run;
    });
  }

  async saveWithTrigger(run: Run, trigger: Message, captureOwnerTurn?: true): Promise<Message> {
    if (!this.messages) throw new Error('Message persistence is required for Run admission');

    return captureOwnerTurn ? this.messages.saveForRun(trigger, run, true) : this.messages.saveForRun(trigger, run);
  }

  async getById(runId: string): Promise<Run | null> {
    try {
      const row = await this.knexClient('runs').where({ id: runId }).first();
      return row ? this.toDomain(row) : null;
    } catch (error) {
      // Only the Run ID is bound here. PostgreSQL rejects a malformed UUID
      // before matching any row. Text-backed stores may use non-UUID IDs.
      if (error instanceof Error && 'code' in error && error.code === '22P02'
        && 'routine' in error && error.routine === 'string_to_uuid') return null;
      throw error;
    }
  }

  async getRunState(runId: string, userId: string): Promise<OwnedRunState | null> {
    const row = await this.knexClient('runs')
      .where({ id: runId, userId })
      .first('conversationId', 'status', 'statusDetail', 'cancelRequestedAt');
    return row ? this.toLifecycleState(row) : null;
  }

  async update(run: Run, authority?: RunExecutionAuthority): Promise<Run> {
    return await this.knexClient.transaction(async transaction => {
      if (authority) {
        if (authority.runId !== run.id) throw new RunExecutionLeaseLostError();

        await assertRunLeaseOwnership(transaction, authority);
      }

      let query = transaction('runs').where({ id: run.id });
      if (typeof query.forUpdate === 'function') {
        query = query.forUpdate();
      }

      const currentRow = await query.first();
      if (!currentRow) {
        throw new Error(`Run with ID ${run.id} not found`);
      }
      const current = this.toDomain(currentRow);

      // A voice hold saved by the decision API takes precedence over a late
      // provider wait. Releasing a hold with consent still pending must park.
      if (current.statusDetail === 'waiting_for_voice_context' && run.statusDetail === 'waiting_for_approval'
        && !await transaction('run_approval_requests').where({ runId: run.id, status: 'pending' }).first('id'))
        return current;

      const authoritative = this.mergeConcurrentUpdate(current, run);
      if (authoritative === current) {
        return current;
      }

      const rows = await transaction('runs')
        .where({ id: run.id })
        .update(this.toPersistence(authoritative))
        .returning('*');
      if (rows[0]?.status === 'completed') {
        await consumeCompletedRunCheckpoints(transaction, run.id);
      }
      return rows[0] ? this.toDomain(rows[0]) : authoritative;
    });
  }

  async recordDispatchState(runId: string, update: RunDispatchStateUpdate): Promise<boolean> {
    if (!update.executionId && !update.clearDeferredStatus) return false;

    const query = this.knexClient('runs').where({ id: runId, status: 'queued', updatedAt: update.expectedUpdatedAt });

    if (update.clearDeferredStatus) query.where({ statusDetail: 'queued_backpressure' });

    const count = await query.update({
      ...(update.executionId ? { engineExecutionId: update.executionId } : {}),
      ...(update.clearDeferredStatus ? { statusDetail: null } : {}),
      updatedAt: new Date(),
    });

    return count === 1;
  }

  async listByConversation(conversationId: string, limit?: number, hasSubagents?: boolean, activeOnly = false): Promise<Run[]> {
    const query = this.knexClient('runs').where({ conversationId });
    if (hasSubagents !== undefined) {
      const children = this.knexClient('subagent_admissions').select('runId')
        .where('subagent_admissions.parentRunId', this.knexClient.ref('runs.id'))
        .where('subagent_admissions.userId', this.knexClient.ref('runs.userId'));
      const boards = this.knexClient('subagent_boards').select('rootRunId')
        .where('subagent_boards.rootRunId', this.knexClient.ref('runs.id'))
        .where('subagent_boards.userId', this.knexClient.ref('runs.userId'));
      if (hasSubagents) query.where(builder => builder.whereExists(children).orWhereExists(boards));
      else query.whereNotExists(children).whereNotExists(boards);
    }

    if (activeOnly) query.whereIn('status', ['queued', 'running']);

    if (limit !== undefined) {
      query.orderBy('createdAt', 'desc').limit(limit);
    }
    const rows = await query;
    return rows.map(row => this.toDomain(row));
  }

  async resumeInterruptedRun(runId: string, userId: string, expectedUpdatedAt: Date): Promise<Run | null> {
    const rows = await this.knexClient('runs')
      .where({ id: runId, userId, status: 'running', updatedAt: expectedUpdatedAt })
      .whereIn('statusDetail', ['waiting_for_recovery', 'waiting_for_budget'])
      .whereNull('cancelRequestedAt')
      .update({
        status: 'queued',
        statusDetail: null,
        errorMessage: null,
        errorCode: null,
        errorRetryable: null,
        updatedAt: new Date(),
      })
      .returning('*');

    return rows[0] ? this.toDomain(rows[0]) : null;
  }

  async listStaleInterruptedInMemoryRuns({
    updatedBefore,
    limit,
    after,
  }: StaleInterruptedRunQuery): Promise<Run[]> {
    if (limit <= 0) {
      return [];
    }

    const query = this.knexClient('runs')
      .whereIn('status', ['queued', 'running'])
      .andWhere('updatedAt', '<=', updatedBefore)
      .andWhere((builder: any) => {
        builder.whereNull('statusDetail').orWhereNotIn('statusDetail', ['waiting_for_approval', 'waiting_for_subagents', 'queued_subagent']);
      })
      .whereNotExists(this.delegatedExecutionSnapshot())
      .orderBy('id', 'asc')
      .limit(limit);
    if (after) {
      query.andWhere('id', '>', after.id);
    }
    const rows = await query;
    return rows.map(row => this.toDomain(row));
  }

  async failStaleInterruptedInMemoryRun(
    runId: string,
    updatedBefore: Date,
    errorMessage: string,
    failedAt: Date,
  ): Promise<Run | null> {
    const updatedCount = await this.knexClient('runs')
      .where({ id: runId })
      .whereIn('status', ['queued', 'running'])
      .andWhere('updatedAt', '<=', updatedBefore)
      .andWhere((builder: any) => {
        builder.whereNull('statusDetail').orWhereNotIn('statusDetail', ['waiting_for_approval', 'waiting_for_subagents', 'queued_subagent']);
      })
      .whereNotExists(this.delegatedExecutionSnapshot())
      .update({
        status: 'failed',
        statusDetail: null,
        errorMessage,
        completedAt: failedAt,
        updatedAt: failedAt,
      });

    if (updatedCount === 0) {
      return null;
    }

    return await this.getById(runId);
  }

  /** The delegated reconciler owns these snapshots, including active model requests. */
  private delegatedExecutionSnapshot(): Knex.QueryBuilder {
    const snapshot = this.knexClient('run_execution_snapshots as recovery')
      .select(this.knexClient.raw('1')).whereRaw('?? = ??', ['recovery.runId', 'runs.id']);
    const enabled = (field: string) => this.knexClient.client.config.client === 'pg'
      ? this.knexClient.raw('(??::jsonb ->> ?) = ?', ['recovery.payload', field, 'true'])
      : this.knexClient.raw('json_extract(??, ?) = ?', ['recovery.payload', `$.${field}`, 1]);

    return snapshot.where(builder => builder.where(enabled('subagentCoordination')).orWhere(enabled('subagentBudget')));
  }

  async deleteTerminalRunsOlderThan(
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    if (limit <= 0) {
      this.loggerService.debug("[KnexRunDao] Skipping terminal run prune because limit is non-positive", {
        cutoff: cutoff.toISOString(),
        limit,
      });
      return 0;
    }

    const runIds = await this.knexClient.transaction(async transaction => {
      const rows = await transaction("runs")
        .whereIn("status", this.terminalStatuses)
        .whereNotExists(transaction('subagents as retained_worker').select(transaction.raw('1'))
          .whereRaw('?? = ??', ['retained_worker.userId', 'runs.userId'])
          .where(builder => builder.whereRaw('?? = ??', ['retained_worker.parentRunId', 'runs.id'])
            .orWhereRaw('?? = ??', ['retained_worker.rootRunId', 'runs.id'])))
        .whereNotExists(transaction('subagent_admissions as retained_admission').select(transaction.raw('1'))
          .whereRaw('?? = ??', ['retained_admission.userId', 'runs.userId'])
          .where(builder => builder.whereRaw('?? = ??', ['retained_admission.runId', 'runs.id'])
            .orWhereRaw('?? = ??', ['retained_admission.parentRunId', 'runs.id'])
            .orWhereRaw('?? = ??', ['retained_admission.rootRunId', 'runs.id'])))
        .andWhere((builder: any) => {
          builder
            .where("completedAt", "<=", cutoff)
            .orWhere((nested: any) => {
              nested.whereNull("completedAt").andWhere("updatedAt", "<=", cutoff);
            });
        })
        .orderBy("completedAt", "asc")
        .orderBy("updatedAt", "asc")
        .limit(limit)
        .select("id");

      const selectedRunIds = rows.map((row: { id: string }) => row.id);
      if (selectedRunIds.length === 0) return selectedRunIds;

      const [eventRows, approvalRequestRows, approvalCheckpointRows, toolInvocationRows] = await Promise.all([
        transaction("run_events").whereIn("runId", selectedRunIds).select("id"),
        transaction("run_approval_requests").whereIn("runId", selectedRunIds).select("id"),
        transaction("run_approval_checkpoints").whereIn("runId", selectedRunIds).select("id"),
        transaction("tool_invocations").whereIn("runId", selectedRunIds).select("id"),
      ]);

      await this.deleteMediaReferences(transaction, "run_snapshot", selectedRunIds);
      await this.deleteMediaReferences(transaction, "run_continuation", selectedRunIds);
      await this.deleteMediaReferences(transaction, "run_event", eventRows.map(row => String(row.id)));
      await this.deleteMediaReferences(transaction, "run_approval", [
        ...approvalRequestRows.map(row => String(row.id)),
        ...approvalCheckpointRows.map(row => String(row.id)),
      ]);
      await this.deleteMediaReferences(transaction, "tool_invocation", toolInvocationRows.map(row => String(row.id)));
      await transaction("runs").whereIn("id", selectedRunIds).delete();
      return selectedRunIds;
    });

    if (runIds.length === 0) {
      this.loggerService.debug("[KnexRunDao] No terminal runs eligible for pruning", {
        cutoff: cutoff.toISOString(),
        limit,
      });
      return 0;
    }

    this.loggerService.debug("[KnexRunDao] Pruned terminal runs", {
      cutoff: cutoff.toISOString(),
      limit,
      deletedCount: runIds.length,
      runIds,
    });

    return runIds.length;
  }

  private async deleteMediaReferences(
    transaction: Knex.Transaction,
    ownerType: MediaReferenceOwnerType,
    ownerIds: string[],
  ): Promise<void> {
    if (ownerIds.length === 0) return;
    await this.mediaReferenceRecorder.deleteReferencesForOwners(
      transaction,
      ownerType,
      ownerIds,
    );
  }

  private mergeConcurrentUpdate(current: Run, incoming: Run): Run {
    if (this.terminalStatuses.includes(current.status)) {
      return current;
    }

    const engineExecutionId = incoming.engineExecutionId ?? current.engineExecutionId;
    if (current.cancelRequestedAt && incoming.status !== 'cancelled') {
      if (engineExecutionId === current.engineExecutionId) {
        return current;
      }
      return { ...current, engineExecutionId, updatedAt: this.latestDate(current.updatedAt, incoming.updatedAt) };
    }

    if (current.status === 'running' && incoming.status === 'queued') {
      if (engineExecutionId === current.engineExecutionId) {
        return current;
      }
      return { ...current, engineExecutionId, updatedAt: this.latestDate(current.updatedAt, incoming.updatedAt) };
    }

    return {
      ...incoming,
      engineExecutionId,
      cancelRequestedAt: current.cancelRequestedAt ?? incoming.cancelRequestedAt,
    };
  }

  private toPersistence(run: Run): Record<string, unknown> {
    return {
      ...run,
      origin: run.origin ?? null,
      taskDefinitionId: run.taskDefinitionId ?? null,
      taskExecutionId: run.taskExecutionId ?? null,
      deviceEventWatcherId: run.deviceEventWatcherId ?? null,
      deviceEventId: run.deviceEventId ?? null,
      statusDetail: run.statusDetail ?? null,
      cancelRequestedAt: run.cancelRequestedAt ?? null,
      engineExecutionId: run.engineExecutionId ?? null,
      resultMessageId: run.resultMessageId ?? null,
      errorMessage: run.errorMessage ?? null,
      errorCode: run.errorCode ?? null,
      errorRetryable: run.errorRetryable ?? null,
      completedAt: run.completedAt ?? null,
    };
  }

  private latestDate(first: Date, second: Date): Date {
    return first.getTime() >= second.getTime() ? first : second;
  }

  private toLifecycleState(row: Record<string, unknown>): OwnedRunState {
    return {
      conversationId: row.conversationId as string,
      status: row.status as Run['status'],
      statusDetail: (row.statusDetail ?? undefined) as Run['statusDetail'],
      cancelRequestedAt: row.cancelRequestedAt == null
        ? undefined
        : new Date(row.cancelRequestedAt as DatabaseTimestamp),
    };
  }

  private toDomain(row: Record<string, unknown>): Run {
    return {
      ...row,
      ...this.toLifecycleState(row),
      createdAt: new Date(row.createdAt as DatabaseTimestamp),
      updatedAt: new Date(row.updatedAt as DatabaseTimestamp),
      completedAt: row.completedAt == null
        ? undefined
        : new Date(row.completedAt as DatabaseTimestamp),
      engineExecutionId: row.engineExecutionId ?? undefined,
      resultMessageId: row.resultMessageId ?? undefined,
      errorMessage: row.errorMessage ?? undefined,
      errorCode: row.errorCode ?? undefined,
      errorRetryable: row.errorRetryable == null ? undefined : Boolean(row.errorRetryable),
    } as Run;
  }
}
