import type { CodeActivity, CodeClarification } from '../CodeClient';
import { groupEntries } from './ToolGroup';

export type ReplyRow = { id: string; reply: CodeClarification; at?: string };

export function timelineRows(activity: CodeActivity, replies: CodeClarification[] = []) {
  const remaining = new Map<string, ReplyRow>();
  replies.forEach((reply, index) => {
    const id = 'clarification:' + index;
    remaining.set(id, { id, reply });
  });

  // The server orders entries, including ties. A reply also separates adjacent tool groups.
  const rows: (CodeActivity['entries'] | ReplyRow)[] = [];
  for (const group of groupEntries(activity)) {
    const entry = group[0];
    if (entry.kind !== 'clarification') {
      rows.push(group);
      continue;
    }
    const item = entry.id && remaining.get(entry.id);
    if (item) {
      rows.push({ ...item, at: entry.at });
      remaining.delete(item.id);
    }
  }

  // A bounded timeline can lose markers before the reply text is archived.
  if (activity.omitted) rows.unshift(...remaining.values());
  else rows.push(...remaining.values());
  return rows;
}
