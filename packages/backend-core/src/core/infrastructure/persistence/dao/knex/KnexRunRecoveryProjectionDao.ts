import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { RunRecoveryProjectionDao } from '../RunRecoveryProjectionDao.js';
import { RunRecoveryProjection } from '../../../../domain/models/runs/RunRecoveryProjection.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import CoreTypes from '../../../di/types.js';

@injectable()
export class KnexRunRecoveryProjectionDao implements RunRecoveryProjectionDao {
  private readonly terminalStatuses = ['completed', 'failed', 'cancelled'];
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
  ) {
    this.knexClient = knexClient;
  }

  async getByRunId(runId: string): Promise<RunRecoveryProjection | null> {
    const row = await this.knexClient('run_recovery_projections').where({ runId }).first();
    return this.mapRow(row);
  }

  async saveIfSequenceAdvances(projection: RunRecoveryProjection): Promise<boolean> {
    return this.saveWithSequenceCondition(projection, false);
  }

  async saveIfSequenceIsCurrentOrNewer(projection: RunRecoveryProjection): Promise<boolean> {
    return this.saveWithSequenceCondition(projection, true);
  }

  async deleteTerminalProjectionsOlderThan(
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    if (limit <= 0) {
      this.loggerService.debug('[KnexRunRecoveryProjectionDao] Skipping recovery projection prune because limit is non-positive', {
        cutoff: cutoff.toISOString(),
        limit,
      });
      return 0;
    }

    const rows = await this.knexClient('run_recovery_projections')
      .whereIn('status', this.terminalStatuses)
      .andWhere((builder: any) => {
        builder
          .where('terminalAt', '<=', cutoff)
          .orWhere((nested: any) => {
            nested.whereNull('terminalAt').andWhere('updatedAt', '<=', cutoff);
          });
      })
      .orderBy('terminalAt', 'asc')
      .orderBy('updatedAt', 'asc')
      .limit(limit)
      .select('runId');

    const runIds = rows.map((row: { runId: string }) => row.runId);

    if (runIds.length === 0) {
      this.loggerService.debug('[KnexRunRecoveryProjectionDao] No terminal recovery projections eligible for pruning', {
        cutoff: cutoff.toISOString(),
        limit,
      });
      return 0;
    }

    await this.knexClient('run_recovery_projections').whereIn('runId', runIds).delete();

    this.loggerService.debug('[KnexRunRecoveryProjectionDao] Pruned terminal recovery projections', {
      cutoff: cutoff.toISOString(),
      limit,
      deletedCount: runIds.length,
      runIds,
    });

    return runIds.length;
  }

  private async saveWithSequenceCondition(
    projection: RunRecoveryProjection,
    allowSameSequence: boolean,
  ): Promise<boolean> {
    const record = this.serialize(projection);
    const operator = allowSameSequence ? '<=' : '<';

    if (this.supportsReturningUpsert()) {
      const updatedFields = {
        conversationId: record.conversationId,
        status: record.status,
        statusDetail: record.statusDetail,
        latestSequence: record.latestSequence,
        partialMessageId: record.partialMessageId,
        partialContentItems: record.partialContentItems,
        resultMessageId: record.resultMessageId,
        errorMessage: record.errorMessage,
        errorCode: record.errorCode,
        errorRetryable: record.errorRetryable,
        updatedAt: record.updatedAt,
        terminalAt: record.terminalAt,
      };

      const result = await this.knexClient('run_recovery_projections')
        .insert(record)
        .onConflict('runId')
        .merge(updatedFields)
        .where('run_recovery_projections.latestSequence', operator, projection.latestSequence)
        .returning('runId');

      return this.didAffectRows(result);
    }

    try {
      await this.knexClient('run_recovery_projections')
        .insert(record)
        .onConflict('runId')
        .ignore();

      const insertedProjection = await this.getByRunId(projection.runId);

      if (insertedProjection?.latestSequence === projection.latestSequence) {
        return true;
      }
    } catch (error: any) {
      if (!this.isUniqueConstraintError(error)) {
        throw error;
      }
    }

    const updated = await this.knexClient('run_recovery_projections')
      .where({ runId: projection.runId })
      .andWhere('latestSequence', operator, projection.latestSequence)
      .update(record);

    return this.didAffectRows(updated);
  }

  private mapRow(row: any): RunRecoveryProjection | null {
    if (!row) {
      return null;
    }

    return {
      runId: row.runId,
      conversationId: row.conversationId,
      status: row.status,
      statusDetail: row.statusDetail ?? undefined,
      latestSequence: row.latestSequence,
      partialMessageId: row.partialMessageId ?? null,
      partialContentItems: this.parseJson(row.partialContentItems) as RunRecoveryProjection['partialContentItems'] ?? [],
      resultMessageId: row.resultMessageId ?? null,
      errorMessage: row.errorMessage ?? null,
      errorCode: row.errorCode ?? null,
      errorRetryable: row.errorRetryable == null ? null : Boolean(row.errorRetryable),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      terminalAt: row.terminalAt ?? null,
    };
  }

  private serialize(projection: RunRecoveryProjection): Record<string, unknown> {
    return {
      runId: projection.runId,
      conversationId: projection.conversationId,
      status: projection.status,
      statusDetail: projection.statusDetail ?? null,
      latestSequence: projection.latestSequence,
      partialMessageId: projection.partialMessageId ?? null,
      partialContentItems: JSON.stringify(projection.partialContentItems ?? []),
      resultMessageId: projection.resultMessageId ?? null,
      errorMessage: projection.errorMessage ?? null,
      errorCode: projection.errorCode ?? null,
      errorRetryable: projection.errorRetryable ?? null,
      createdAt: projection.createdAt,
      updatedAt: projection.updatedAt,
      terminalAt: projection.terminalAt ?? null,
    };
  }

  private isUniqueConstraintError(error: any): boolean {
    const code = error?.cause?.code || error?.code;
    return code === '23505' || code === 'SQLITE_CONSTRAINT';
  }

  private parseJson(value: unknown): unknown {
    if (typeof value !== 'string') {
      return value ?? null;
    }

    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }

  private supportsReturningUpsert(): boolean {
    const clientName = String(this.knexClient.client.config.client ?? '').toLowerCase();

    return clientName.includes('pg') || clientName.includes('postgres') || clientName.includes('sqlite');
  }

  private didAffectRows(result: unknown): boolean {
    if (typeof result === 'number') {
      return result > 0;
    }

    if (typeof result === 'bigint') {
      return result > 0n;
    }

    if (Array.isArray(result)) {
      return result.length > 0;
    }

    if (result && typeof result === 'object' && 'rowCount' in result) {
      const rowCount = (result as { rowCount?: number }).rowCount;
      return typeof rowCount === 'number' && rowCount > 0;
    }

    return false;
  }
}
