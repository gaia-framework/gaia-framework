import { day } from './Insight.js';
import type { Statement } from './MemoryRules.js';

// Match completed, comparable work, never instructions or copied approvals.
// Only normalize conjunctions. Preserve the exact operation, object and order.
const verbs = new Set(['ran', 'checked', 'exported', 'reviewed', 'sent', 'prepared']);
const modifiers = new Set([
  'daily',
  'weekly',
  'monthly',
  'morning',
  'evening',
  'readiness',
  'status',
  'sales',
  'release',
  'test',
  'build',
  'integration',
  'unit',
  'project',
  'activity',
  'synthetic',
  'deployment',
  'usage',
  'expense',
  'team',
  'progress',
  'safety',
  'quality',
  'final',
  'summary',
]);
const objects = new Set([
  'report',
  'checklist',
  'summaries',
  'summary',
  'import',
  'export',
  'result',
  'test',
  'build',
  'counter',
  'log',
  'brief',
  'check',
  'metric',
  'dashboard',
  'invoice',
  'spreadsheet',
  'backup',
  'suite',
]);

function completed(step: string) {
  const [verb, ...words] = step.split(' ');
  const object = words.pop() ?? '';
  if (!verbs.has(verb) || !(objects.has(object) || objects.has(object.replace(/s$/, '')))) return false;
  if (['the', 'a', 'my'].includes(words[0])) words.shift();
  return words.length <= 3 && words.every((word) => modifiers.has(word));
}

function sequence(quote: string) {
  if (quote.length > 360) return;
  const text = quote.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.]$/, '');
  if (!text.startsWith('i ')) return;
  const steps = text.slice(2).split(/,? (?:and then|then|and) (?:i )?/);
  if (steps.length > 4 || !steps.every(completed)) return;
  return steps.join(' then ');
}

export function routinePatterns(records: Statement[], now: number) {
  const groups = new Map<string, Statement[]>();
  const recent = records
    .filter(
      (s) => s.basis === 'episode' && s.conversationId && s.observed >= now - 30 * day && s.observed <= now,
    )
    .sort((a, b) => b.observed - a.observed);
  for (const record of recent) {
    const key = sequence(record.quote);
    if (!key) continue;
    const group = groups.get(key) ?? [];
    if (group.length === 3) continue;
    if (group.some((r) => r.conversationId === record.conversationId || r.observed - record.observed < day))
      continue;
    group.push(record);
    groups.set(key, group);
  }
  return [...groups].filter(([, group]) => group.length === 3 && group[0].observed > now - 7 * day);
}
