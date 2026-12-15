import type { Knex } from 'knex';
import { day } from '../../domain/Insight.js';

// A priority alert consumes the shared allowance once, including on 25-hour local days.
// Legacy rows count as ordinary since we cannot establish their urgency retrospectively.
export function ordinaryCount(rows: { bucket: string }[]) {
  return rows.filter((row) => !row.bucket.endsWith(':priority')).length;
}

export function currentUsage(db: Knex, userId: string, bucket: string, now: number) {
  const type = bucket.split(':')[0];
  const query = db('insight_reservations').where({ userId });
  if (type !== 'alert' && type !== 'model') return query.andWhere({ bucket });
  const base = bucket.replace(/:priority$/, '');
  const today = type === 'alert' ? [base, base + ':priority'] : [bucket];
  return query.andWhere((q) =>
    q
      .whereIn('bucket', today)
      .orWhere((inner) => inner.where('bucket', 'like', type + ':%').andWhere('at', '>', now - day)),
  );
}
