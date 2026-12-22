import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1).max(max);

const item = z.object({
  label: text(100),
  detail: z.string().trim().max(180),
  value: z.string().trim().max(48),
}).strict();

export const sectionProps = z.object({
  heading: text(90),
  items: z.array(item).min(2).max(8),
}).strict();

const section = sectionProps.extend({
  kind: z.enum(['checklist', 'comparison', 'bars', 'quiz']),
}).refine(({ kind, items }) => {
  if (kind === 'bars') {
    return items.every(({ value }) => /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)));
  }
  if (kind === 'comparison') return items.every(({ detail, value }) => Boolean(detail && value));
  return items.every(({ detail, value }) => !value && (kind !== 'quiz' || Boolean(detail)));
});

const answerSchema = z.object({
  version: z.literal(1),
  title: text(90),
  sections: z.array(section).min(1).max(4),
}).strict().refine(answer => answer.sections.reduce((sum, s) => sum + s.items.length, 0) <= 24);

export type Answer = z.infer<typeof answerSchema>;
export type SectionProps = z.infer<typeof sectionProps>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Zod can visit every element even when an array is already too long.
// Bound the raw display tree before either schema sees it, including saved
// messages and locally combined sections. Leave field rules to the schemas.
function boundedRecord(value: unknown, list?: string): value is Record<string, unknown> {
  if (!isRecord(value)) return false;

  let count = 0;
  for (const key in value) {
    if (!Object.hasOwn(value, key) || ++count > 6 || key.length > 16) return false;
    if (key === list) continue;
    const field = value[key];
    if (key === 'version' && typeof field === 'number') continue;
    if (typeof field !== 'string' || field.length > 700) return false;
  }
  return true;
}

const budgets = {
  1: { list: 'sections', entries: 4, items: 8, total: 24 },
  2: { list: 'nodes', entries: 48, items: 16, total: 130 },
} as const;

function boundedAnswer(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.version !== 1 && value.version !== 2) return false;
  const budget = budgets[value.version];
  if (!boundedRecord(value, budget.list)) return false;
  const entries = value[budget.list];
  if (!Array.isArray(entries) || entries.length > budget.entries) return false;

  let count = 0;
  for (const entry of entries) {
    if (!boundedRecord(entry, 'items') || !Array.isArray(entry.items)) return false;
    count += entry.items.length;
    if (entry.items.length > budget.items || count > budget.total) return false;
    for (const item of entry.items) {
      if (!boundedRecord(item)) return false;
    }
  }
  return true;
}

// The model may supply content only. Never interpret model-authored A2UI messages,
// bindings, links, HTML, function names or actions, even when replaying saved runs.
export function displayValue(result: unknown): unknown {
  if (!result || typeof result !== 'object' || !('value' in result)) return;
  if ('redactions' in result && (!Array.isArray(result.redactions) || result.redactions.length)) return;
  if ('collapsed' in result && (!Array.isArray(result.collapsed) || result.collapsed.length)) return;
  if (boundedAnswer(result.value)) return result.value;
}

export function parseAnswer(result: unknown): Answer | undefined {
  const parsed = answerSchema.safeParse(displayValue(result));
  if (parsed.success && new TextEncoder().encode(JSON.stringify(parsed.data)).length <= 10 * 1024) {
    return parsed.data;
  }
}
