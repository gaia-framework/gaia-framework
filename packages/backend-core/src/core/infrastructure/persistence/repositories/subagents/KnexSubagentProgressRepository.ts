import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import CoreTypes from '../../../di/types.js';
import type { SubagentProgressRepository } from '../../../../domain/ports/repositories/subagents/SubagentProgressRepository.js';
import type { SubagentProgressLimits, SubagentReport } from '../../../../domain/models/subagents/SubagentProgress.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

@injectable()
export class KnexSubagentProgressRepository implements SubagentProgressRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly db: Knex) {}

  async append(userId: string, childRunId: string, invocationId: string, message: string,
    limits: SubagentProgressLimits, now: Date): Promise<SubagentReport> {
    return await this.db.transaction(async trx => {
      const lineage = await trx('runs').where({ id: childRunId, userId }).first('subagentId', 'parentRunId');

      if (!lineage?.subagentId || !lineage.parentRunId) throw this.notFound();
      // Match admission/cancellation lock order: parent before child.
      const parent = await this.lockRun(trx, userId, lineage.parentRunId);
      const child = await this.lockRun(trx, userId, childRunId);

      if (!child || child.parentRunId !== lineage.parentRunId || child.subagentId !== lineage.subagentId) throw this.notFound();

      const existing = await trx('subagent_reports').where({ userId, childRunId, invocationId }).first();

      if (existing) {
        if (existing.message !== message) throw new AppError(409, 'Progress invocation already has different content.', { code: 'idempotency_conflict' });

        return this.map(existing);
      }

      const worker = await trx('subagents').where({ id: child.subagentId, userId }).first('lifecycle');

      if (!this.active(child) || !this.active(parent) || worker?.lifecycle !== 'open')
        throw new AppError(409, 'The task is no longer accepting progress.', { code: 'parent_run_closed' });

      const previous = await trx('subagent_reports').where({ userId, childRunId }).orderBy('sequence', 'desc').first();

      if (previous && ((limits.maxReportsPerRun != null && Number(previous.sequence) >= limits.maxReportsPerRun)
        || now.getTime() - new Date(previous.createdAt).getTime() < limits.minIntervalMs))
        throw new AppError(429, 'Progress reports are too frequent or the report limit was reached.', { code: 'subagent_report_limit' });

      const pending = await trx('subagent_reports').where({ userId, childRunId }).whereNull('deliveredBy').count({ count: '*' }).first();

      if (Number(pending?.count ?? 0) >= (limits.maxPendingReportsPerRun ?? 256))
        throw new AppError(429, 'The parent must consume pending progress before more can be stored.', { code: 'subagent_report_backpressure' });

      const report: SubagentReport = {
        id: randomUUID(),
        subagentId: child.subagentId,
        childRunId,
        parentRunId: child.parentRunId,
        sequence: Number(previous?.sequence ?? 0) + 1,
        message,
        createdAt: now
      };

      await trx('subagent_reports').insert({ ...report, userId, invocationId });

      return report;
    });
  }

  async list(userId: string, subagentId: string, limit: number): Promise<SubagentReport[]> {
    const rows = await this.db('subagent_reports').where({ userId, subagentId })
      .orderBy('createdAt', 'desc').orderBy('id', 'desc').limit(Math.max(1, Math.min(64, limit)));
    return rows.reverse().map(row => this.map(row));
  }

  async hasPending(userId: string, parentRunId: string, childRunIds: readonly string[]): Promise<boolean> {
    if (!childRunIds.length) return false;
    return Boolean(await this.db('subagent_reports').where({ userId, parentRunId }).whereNull('deliveredBy')
      .whereIn('childRunId', [...childRunIds]).first('id'));
  }

  async take(userId: string, parentRunId: string, childRunIds: readonly string[], receiptId: string): Promise<SubagentReport[]> {
    return await this.db.transaction(async trx => {
      const parent = await this.lockRun(trx, userId, parentRunId);
      if (!parent) throw this.notFound();
      const receipt = await trx('subagent_report_receipts').where({ userId, parentRunId, receiptId }).first();
      if (receipt) {
        const ids: string[] = typeof receipt.reportIds === 'string' ? JSON.parse(receipt.reportIds) : receipt.reportIds;
        const rows = await trx('subagent_reports').where({ userId, parentRunId }).whereIn('id', ids).orderBy('createdAt').orderBy('id');
        return rows.map(row => this.map(row));
      }
      if (!this.active(parent)) throw new AppError(409, 'The parent task is no longer active.', { code: 'parent_run_closed' });
      const rows = childRunIds.length ? await trx('subagent_reports').where({ userId, parentRunId })
        .whereNull('deliveredBy').whereIn('childRunId', [...childRunIds]).orderBy('createdAt').orderBy('id').limit(16) : [];
      // An empty observation must not consume this call: it can still suspend for a later report.
      if (!rows.length) return [];
      const ids = rows.map(row => String(row.id));
      await trx('subagent_report_receipts').insert({ userId, parentRunId, receiptId, reportIds: JSON.stringify(ids) });
      await trx('subagent_reports').where({ userId, parentRunId }).whereIn('id', ids).update({ deliveredBy: receiptId });
      return rows.map(row => this.map(row));
    });
  }

  async listUnpublished(limit: number): Promise<Array<{ userId: string; report: SubagentReport }>> {
    const rows = await this.db('subagent_reports').where({ published: false }).orderBy('createdAt').limit(limit);
    return rows.map(row => ({ userId: row.userId, report: this.map(row) }));
  }

  async markPublished(reportId: string): Promise<void> {
    await this.db('subagent_reports').where({ id: reportId }).update({ published: true });
  }

  private async lockRun(trx: Knex.Transaction, userId: string, id: string): Promise<Record<string, any> | undefined> {
    // A no-op write serializes both SQLite and PostgreSQL callers before reading the predicate.
    await trx('runs').where({ id, userId }).update({ updatedAt: trx.ref('updatedAt') });
    return trx('runs').where({ id, userId }).first();
  }

  private active(run: Record<string, any> | undefined): boolean {
    return Boolean(run && ['queued', 'running'].includes(run.status) && !run.cancelRequestedAt);
  }

  private map(row: Record<string, any>): SubagentReport {
    return { id: row.id, subagentId: row.subagentId, childRunId: row.childRunId, parentRunId: row.parentRunId,
      sequence: Number(row.sequence), message: row.message, createdAt: new Date(row.createdAt) };
  }

  private notFound(): AppError {
    return new AppError(404, 'Subagent progress not found.', { code: 'subagent_not_found' });
  }
}
