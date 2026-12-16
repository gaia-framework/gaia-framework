import type { Assignment } from '../../domain/Assignment.js';
import type { Activity, Row } from '../../../activity/application/Activity.js';
import type { InsightService } from '../../../proactive-intelligence/application/InsightService.js';
import type { Destination, State } from './Contract.js';
import { matches } from './Repository.js';

type Headline = State['items'][number];
function headline(r: Row): Headline {
  const { id, source, sourceId, title, detail, status, updatedAt, needsYou, conversationId } = r;
  const reason = needsYou
    ? 'Waiting for your decision'
    : status === 'failed'
      ? 'Check the failure'
      : r.section === 'history'
        ? 'Outcome recorded'
        : 'Progress update';
  return { id, source, sourceId, title, detail, status, updatedAt, needsYou, conversationId, reason };
}

export async function briefing(
  activity: Activity,
  insights: InsightService,
  owner: string,
  scope: Destination,
  since?: string,
  observe?: (assignment: Assignment) => void,
) {
  const newer = (at: string) => !since || Date.parse(at) >= Date.parse(since);
  const { rows, partial, eligible } = await activity.highlights(
    owner,
    (r) => matches(scope, r) && (r.needsYou || newer(r.updatedAt)),
    observe,
  );
  const items = rows.map(headline);
  let total = eligible;
  try {
    const current = await insights.briefingItems(owner, scope);
    for (const entry of current) {
      if (!entry.urgent && !newer(entry.updatedAt)) continue;
      total++;
      items.push({
        id: 'insight:' + entry.id,
        source: 'insight',
        sourceId: entry.id,
        title: entry.title,
        detail: entry.summary,
        status: 'active',
        updatedAt: entry.updatedAt,
        needsYou: entry.urgent,
        reason: entry.why,
      });
    }
  } catch {
    partial.push('insight');
  }
  items.sort(
    (a, b) =>
      Number(b.needsYou) - Number(a.needsYou) ||
      Date.parse(b.updatedAt) - Date.parse(a.updatedAt) ||
      b.id.localeCompare(a.id),
  );
  return { items: items.slice(0, 3), partial, total };
}
