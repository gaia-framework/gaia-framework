import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { isDeepStrictEqual } from 'node:util';
import CoreTypes from '../../../di/types.js';
import {
  RunExecutionPolicyConflict, type RunExecutionPolicyExtension, type RunExecutionPolicyRepository,
  type RunExecutionPolicyRevision
} from '../../../../domain/ports/repositories/runs/RunExecutionPolicyRepository.js';
import type { PersistedStartRunInput } from '../../../../domain/models/runs/RunExecutionSnapshot.js';

function decode<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

@injectable()
export class KnexRunExecutionPolicyRepository implements RunExecutionPolicyRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly db: Knex) { }

  async getRevision(runId: string, userId: string): Promise<number> {
    const row = await this.db('runs as r').leftJoin('run_execution_policy_revisions as p', 'p.runId', 'r.id')
      .where({ 'r.id': runId, 'r.userId': userId }).first('p.revision');

    if (!row) throw new RunExecutionPolicyConflict('not_found');

    return Number(row.revision ?? 0);
  }

  async extend(runId: string, userId: string, extension: RunExecutionPolicyExtension): Promise<RunExecutionPolicyRevision> {
    const { idempotencyKey, expectedRevision, limits } = extension;

    if (!idempotencyKey.trim() || idempotencyKey.length > 255 || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
      || !Object.keys(limits).length || Object.keys(limits).some(key => !['maxToolCallRounds', 'deadlineAt'].includes(key)))
      throw new RunExecutionPolicyConflict('invalid_extension');

    return this.db.transaction(async trx => {
      // A no-op write locks the owning Run in both SQLite and PostgreSQL.
      const owned = await trx('runs').where({ id: runId, userId }).update({ updatedAt: trx.ref('updatedAt') });

      if (!owned) throw new RunExecutionPolicyConflict('not_found');

      const replay = await trx('run_execution_policy_extensions').where({ runId, userId, idempotencyKey }).first();

      if (replay) {
        if (!isDeepStrictEqual(decode(replay.request), extension)) throw new RunExecutionPolicyConflict('idempotency_conflict');

        return decode<RunExecutionPolicyRevision>(replay.result);
      }

      const run = await trx('runs').where({ id: runId, userId }).first();

      if (run.status !== 'running' || !['waiting_for_budget', 'waiting_for_recovery'].includes(run.statusDetail) || run.cancelRequestedAt)
        throw new RunExecutionPolicyConflict('not_paused');

      const activeLease = await trx('run_processing_leases').where({ runId }).where('expiresAt', '>', new Date()).first();

      if (activeLease) throw new RunExecutionPolicyConflict('execution_busy');

      await trx('run_execution_policy_revisions').insert({ runId, revision: 0 }).onConflict('runId').ignore();
      const policy = await trx('run_execution_policy_revisions').where({ runId }).first();

      if (Number(policy.revision) !== expectedRevision) throw new RunExecutionPolicyConflict('revision_conflict');

      const snapshot = await trx('run_execution_snapshots').where({ runId }).first();
      const input = snapshot ? decode<PersistedStartRunInput>(snapshot.payload) : undefined;

      if (!input?.execution?.durable || (input.execution.version !== undefined && input.execution.version !== 1))
        throw new RunExecutionPolicyConflict('invalid_extension');

      const settings = { ...input.execution };

      if (limits.maxToolCallRounds !== undefined) {
        const next = limits.maxToolCallRounds;

        if (next !== null && (!Number.isSafeInteger(next) || next < 1 || settings.maxToolCallRounds == null || next < settings.maxToolCallRounds))
          throw new RunExecutionPolicyConflict('invalid_extension');

        settings.maxToolCallRounds = next;
      }

      if (limits.deadlineAt !== undefined) {
        const next = limits.deadlineAt;

        if (next === null) {
          delete settings.deadlineAt;
          settings.maxDurationMs = null;
        }
        else {
          const time = Date.parse(next);
          const previous = settings.deadlineAt ? Date.parse(settings.deadlineAt) : undefined;

          if (!Number.isFinite(time) || time <= Date.now() || previous === undefined || !Number.isFinite(previous) || time < previous)
            throw new RunExecutionPolicyConflict('invalid_extension');

          settings.deadlineAt = new Date(time).toISOString();
          // Absolute deadline is authoritative. Duration is informational after an extension.
          settings.maxDurationMs = time - new Date(run.createdAt).getTime();
        }
      }

      const result = { revision: expectedRevision + 1, settings };
      const now = new Date();

      await trx('run_execution_snapshots').where({ runId }).update({ payload: JSON.stringify({ ...input, execution: settings }), updatedAt: now });
      await trx('run_execution_policy_revisions').where({ runId }).update({ revision: result.revision });
      await trx('runs').where({ id: runId, userId }).update({ updatedAt: now });
      await trx('run_execution_policy_extensions').insert({
        runId,
        userId,
        idempotencyKey,
        request: JSON.stringify(extension),
        result: JSON.stringify(result),
        createdAt: now
      });

      return result;
    });
  }
}
