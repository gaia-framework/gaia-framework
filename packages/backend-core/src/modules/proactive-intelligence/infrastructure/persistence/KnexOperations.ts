import type { Knex } from 'knex';
import { day, iso, type Scope, type Preferences } from '../../domain/Insight.js';
import type { Account, SourceDiagnostic } from '../../application/Ports.js';
import type { HistoryPreview, ImportGrant, OperationsStore } from '../../application/Operations.js';

export class KnexOperations implements OperationsStore {
  constructor(private readonly db: Knex) {}
  async grants(userId: string): Promise<ImportGrant[]> {
    return this.db('insight_imports')
      .where({ userId })
      .select('id', 'projectId', 'assistantId', 'source', 'expires');
  }
  async invalidate(tx: Knex.Transaction, userId: string, p: Preferences) {
    await tx('insight_reviews').where({ userId }).del();
    await tx('insight_diagnostics').where({ userId }).del();
    const sources = new Set(p.sources);
    const grants: ImportGrant[] = await tx('insight_imports').where({ userId });
    const obsolete = grants.filter(
      (g) =>
        !p.enabled ||
        !p.categories.includes('commitment') ||
        !sources.has(g.source) ||
        (g.projectId && !sources.has('project:' + g.projectId)) ||
        (g.assistantId && !sources.has('assistant:' + g.assistantId)),
    );
    if (obsolete.length)
      await tx('insight_imports')
        .where({ userId })
        .whereIn(
          'id',
          obsolete.map((g) => g.id),
        )
        .del();
  }
  async preview(review: HistoryPreview) {
    await this.db('insight_reviews')
      .insert({ ...review, ids: JSON.stringify(review.ids) })
      .onConflict('userId')
      .merge();
  }
  async approve(a: Account, scope: Scope, id: string, items: ImportGrant[], now: number) {
    const { userId, revision } = a;
    return this.db.transaction(async (tx) => {
      const locked = await tx('insight_accounts')
        .where({ userId, revision, enabled: true })
        .update({ revision });
      if (!locked) return false;
      const review = await tx('insight_reviews')
        .where({ userId, id, revision, ...scope })
        .where('expires', '>', now)
        .first();
      if (!review) return false;
      const allowed = new Set<string>(JSON.parse(review.ids));
      if (items.some((g) => !allowed.has(g.id) || g.expires <= now)) return false;
      const used = await tx('insight_reviews').where({ userId, id }).del();
      if (!used) return false;
      await tx('insight_imports')
        .insert(items.map((g) => ({ ...g, userId })))
        .onConflict(['userId', 'id'])
        .ignore();
      await tx('insight_accounts').where({ userId, revision }).update({ requested: now, due: now });
      return true;
    });
  }
  async record(a: Account, lease: string, sources: SourceDiagnostic[], now: number, success: boolean) {
    const { userId, revision } = a;
    await this.db.transaction(async (tx) => {
      if (
        !(await tx('insight_accounts')
          .where({ userId, revision, lease, enabled: true })
          .update({ failed: !success }))
      )
        return;
      const checked = new Map<string, SourceDiagnostic>();
      for (const event of sources) {
        if (a.settings.sources.includes(event.source) && checked.get(event.source)?.status !== 'unavailable')
          checked.set(event.source, event);
      }
      const update = { sources: JSON.stringify([...checked.values()]), ...(success && { lastSweepAt: now }) };
      await tx('insight_diagnostics')
        .insert({ userId, ...update })
        .onConflict('userId')
        .merge(update);
    });
  }
  async diagnostics(a: Account, now: number) {
    const { userId } = a;
    const [state, snapshot, usage] = await Promise.all([
      this.db('insight_accounts').where({ userId, enabled: true }).first('leaseUntil', 'due'),
      this.db('insight_diagnostics').where({ userId }).first(),
      this.db('insight_reservations')
        .where({ userId })
        .where('at', '>', now - day)
        .andWhere((q) => q.whereLike('bucket', 'model:%').orWhereLike('bucket', 'alert:%'))
        .pluck('bucket') as Promise<string[]>,
    ]);
    const sources: SourceDiagnostic[] = state && snapshot ? JSON.parse(snapshot.sources) : [];
    return {
      lastSweepAt: snapshot?.lastSweepAt ? iso(Number(snapshot.lastSweepAt)) : null,
      pending: state && Number(state.due) <= now ? 1 : 0,
      staleLease: Boolean(state?.leaseUntil && Number(state.leaseUntil) <= now),
      modelRequests: usage.filter((x) => x.startsWith('model:')).length,
      interruptions: usage.filter((x) => x.startsWith('alert:')).length,
      sources: sources
        .filter((s) => a.settings.sources.includes(s.source))
        .map((s) => ({
          source: s.source,
          status: s.status,
          checkedAt: iso(s.checkedAt),
          retryAt: s.retryAt ? iso(s.retryAt) : null,
        })),
    };
  }
  async cleanup(now: number) {
    await this.db('insight_reviews').where('expires', '<=', now).del();
    await this.db('insight_imports').where('expires', '<=', now).del();
  }
}
