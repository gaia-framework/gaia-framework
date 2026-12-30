import { randomUUID } from 'node:crypto';
import type { PendingQuestion, QuestionItem } from '../../../modules/code/domain/Session.js';

// Suggested answers are optional. A malformed suggestion list must not
// interrupt the durable run or change which operation the tool performs.
function choices(raw: unknown) {
  let value = raw;
  if (typeof raw === 'string') {
    if (raw.length > 4000 || !raw.trim().startsWith('[')) return [];
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }

  if (!Array.isArray(value) || value.length > 5) return [];
  const options = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry.trim() || entry.length > 120) return [];
    options.add(entry.trim());
  }
  return [...options];
}

// Validate the whole group before assigning it to a task. Model-supplied
// identifiers, drafts and decisions are never copied into the request.
export function workspaceGroup(raw: unknown): PendingQuestion | undefined {
  let entries = raw;
  if (typeof entries === 'string') {
    if (entries.length > 32000) return;
    try {
      entries = JSON.parse(entries);
    } catch {
      return;
    }
  }
  if (!Array.isArray(entries) || entries.length < 2 || entries.length > 5) return;

  const items: QuestionItem[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry.text !== 'string') return;
    const text = entry.text.trim();
    const key = text.replace(/\s+/g, ' ').toLowerCase();
    if (!key || text.length > 1000 || seen.has(key)) return;
    seen.add(key);
    items.push({ id: randomUUID(), text, options: choices(entry.options) });
  }

  // Older clients still receive a readable explanation. A singular reply
  // cannot close this group, even if it carries the current question ID.
  return {
    id: randomUUID(),
    text: 'Open this task in an updated GAIA Code client to answer ' + items.length + ' questions.',
    options: [],
    items,
  };
}

export function sameRequest(current: PendingQuestion, next?: PendingQuestion) {
  if (!current.items) return !!next && !next.items && next.text === current.text;
  return (
    current.items.length === next?.items?.length &&
    current.items.every((item, i) => {
      const other = next.items?.[i];
      return other?.text === item.text && JSON.stringify(other.options) === JSON.stringify(item.options);
    })
  );
}

export function workspaceQuestion(content: unknown, path: unknown) {
  if (typeof content === 'string' && content.trim()) {
    if (content.length > 1000) return;
    return { text: content.trim(), options: choices(path) };
  }

  // Some models put the question in the first string field instead.
  // Accept only a complete, bounded question, never a file or JSON payload.
  if (typeof path !== 'string' || path.length > 1000) return;
  const text = path.trim();
  if (text.length < 2 || text.startsWith('[') || text.startsWith('{') || !/[?？]$/.test(text)) return;
  return { text, options: [] };
}
