import { z } from 'zod';
import { calculate } from './calculation';
import { displayValue } from './answerSchema';

export const containers = ['column', 'row', 'grid', 'card', 'tabs', 'accordion'] as const;
export const controls = ['slider', 'input', 'checkbox', 'options', 'select', 'date'] as const;
export const visuals = ['metric', 'progress', 'line', 'pie', 'table', 'bars', 'timeline', 'diagram'] as const;
export const connected = ['image', 'media', 'button', 'tasks', 'workflows', 'devices', 'approvals'] as const;
export const kinds = [
  ...containers, ...controls, ...visuals, ...connected,
  'heading', 'text', 'markdown', 'icon', 'badge', 'divider', 'checklist', 'quiz',
] as const;

const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/)
  .refine(key => key !== 'root' && key !== 'prototype' && !Object.hasOwn(Object.prototype, key));
const item = z.object({
  label: z.string().min(1).max(140),
  value: z.string().max(180),
  detail: z.string().max(360),
}).strict();

const node = z.object({
  id: name,
  parent: z.union([name, z.literal('')]),
  kind: z.enum(kinds),
  label: z.string().max(140),
  value: z.string().max(700),
  items: z.array(item).max(16),
}).strict();

const documentSchema = z.object({
  version: z.literal(2),
  revises: z.literal('previous').optional(),
  title: z.string().trim().min(1).max(90),
  nodes: z.array(node).min(1).max(48),
}).strict();

export type Composition = z.infer<typeof documentSchema>;
export type Block = Composition['nodes'][number];
export type Inputs = ReadonlyMap<string, string>;

export function sliderSettings(value: string) {
  const [initial, min, max, step] = value.split('|').map(Number);
  return { initial, min, max, step };
}

function safeBlock(block: Block) {
  const { kind, items, value } = block;
  if (kind === 'slider') {
    const { initial, min, max, step } = sliderSettings(value);
    const steps = (max - min) / step;
    return value.split('|').length === 4 && [initial, min, max, step, steps].every(Number.isFinite)
      && min < max && initial >= min && initial <= max && step > 0
      && steps >= 1 - 1e-7 && steps <= 1_000_000 + 1e-7;
  }

  if (['quiz', 'checklist', 'options', 'select', 'timeline', 'table', 'diagram', 'bars', 'line', 'pie'].includes(kind)) {
    return items.length > 0;
  }

  return kind !== 'button' || value !== 'create_tasks' || items.length > 0;
}

// Only accept complete, bounded, parent-first trees. Never forward model
// objects to the SDK as protocol messages, actions, bindings or raw props.
export function parseComposition(result: unknown): Composition | undefined {
  const parsed = documentSchema.safeParse(displayValue(result));
  if (!parsed.success) return;
  const answer = parsed.data;
  if (new TextEncoder().encode(JSON.stringify(answer)).length > 24 * 1024) return;

  const seen = new Set<string>();
  const depths = new Map([['', 0]]);
  let count = 0;
  for (const block of answer.nodes) {
    const { id, parent, kind, items } = block;
    const depth = depths.get(parent);
    count += items.length;
    if (depth === undefined || depth >= 6 || seen.has(id) || count > 130 || !safeBlock(block)) return;
    seen.add(id);
    if (containers.some(c => c === kind)) depths.set(id, depth + 1);
  }
  return answer;
}

function initialValue(block: Block) {
  if (block.kind === 'slider') return String(sliderSettings(block.value).initial);
  if (block.kind === 'options' || block.kind === 'select') {
    return block.items.find(item => item.value === block.value)?.value ?? block.items[0].value;
  }
  return block.value;
}

type Scalar = string | number;

function format(value: Scalar) {
  return typeof value === 'string' ? value : String(Number(value.toPrecision(12)));
}

function evaluate(source: string, read: (key: string) => Scalar): Scalar {
  if (source.startsWith('=')) {
    try {
      return calculate(source.slice(1), read);
    } catch {
      return '—';
    }
  }

  // Cap expanded strings as well as the wire payload. A repeated reference
  // chain must not grow the data model exponentially.
  const exact = /^\{([A-Za-z][A-Za-z0-9_]{0,39})\}$/.exec(source);
  if (exact) return read(exact[1]);
  let result = '';
  let offset = 0;
  for (const match of source.matchAll(/\{([A-Za-z][A-Za-z0-9_]{0,39})\}/g)) {
    result += source.slice(offset, match.index) + format(read(match[1]));
    if (result.length >= 1200) return result.slice(0, 1200);
    offset = match.index + match[0].length;
  }
  return (result + source.slice(offset)).slice(0, 1200);
}

export function resolveBlocks(answer: Composition, inputs: Inputs): Block[] {
  const byId = new Map(answer.nodes.map(block => [block.id, block]));
  const resolved = new Map<string, Scalar>();
  function read(id: string): Scalar {
    const previous = resolved.get(id);
    if (previous !== undefined) return previous;
    const block = byId.get(id);
    if (!block) return '—';
    if (controls.some(kind => kind === block.kind)) return inputs.get(id)?.slice(0, 180) ?? initialValue(block);
    if (block.kind !== 'metric') return '—';
    resolved.set(id, '—');
    const value = evaluate(block.value, read);
    resolved.set(id, value);
    return value;
  }

  function interpolate(source: string, numeric = false) {
    const result = evaluate(source, read);
    if (numeric && (result === 'true' || result === 'false')) return result === 'true' ? '1' : '0';
    return format(result);
  }

  return answer.nodes.map(block => ({
    ...block,
    label: interpolate(block.label),
    value: controls.some(kind => kind === block.kind) || block.kind === 'metric'
      ? format(read(block.id)) : interpolate(block.value, block.kind === 'progress'),
    items: block.items.map(item => ({
      label: interpolate(item.label),
      value: ['select', 'options'].includes(block.kind) ? item.value
        : interpolate(item.value, ['line', 'bars', 'pie'].includes(block.kind)),
      detail: interpolate(item.detail),
    })),
  }));
}
