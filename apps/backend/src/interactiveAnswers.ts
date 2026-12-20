import { defineFunctionToolSchemas, ToolExecutionFailure, type ToolSpec } from '@gaia-framework/backend-core';

const containers = new Set(['row', 'column', 'grid', 'card', 'tabs', 'accordion']);
const controls = new Set(['checkbox', 'slider', 'select', 'input', 'date', 'options']);
const connected = new Set(['tasks', 'workflows', 'devices', 'approvals', 'image', 'media']);
const charts = new Set(['bars', 'line', 'pie']);
const kinds = [
  ...containers, 'divider', 'text', 'heading', 'icon', 'badge', 'markdown',
  'metric', 'progress', 'table', 'timeline', ...charts, 'diagram', ...controls,
  'button', 'checklist', 'quiz', ...connected,
];
const identifier = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const maxBytes = 24 * 1024;
const maxItems = 130;

const schemas = defineFunctionToolSchemas({
  present_ui: {
    name: 'present_ui',
    description: 'Compose an interactive answer when requested or when controls, comparisons or visuals clearly help. '
      + 'Prefer one call. For independent sections, append using the same title and fresh IDs. Keep dependencies in one call. '
      + 'Across the whole reply, stay within 4 calls, 64 nodes, 160 items and 32 KiB total. Use Markdown for anything beyond that. '
      + 'Skip greetings, simple Q&A, code and text-only requests. Use a compact layout and real choices. '
      + 'A control is a variable. Use its EXACT id in every formula. Never invent other variable names. '
      + 'Bind prices to the selected value, e.g. ={room}*{nights}. Never copy a choice default into a formula. Use plain 110 for a fixed price. '
      + 'Use options for clickable choice cards. Use a row for 2–3 metrics, a column for full width controls. '
      + 'For reminders use a button like {"id":"save","parent":"","kind":"button","label":"Create tasks","value":"create_tasks",'
      + '"items":[{"label":"Book tickets","value":"","detail":"Check dates"}]}. For follow-ups use a button with a message in value. '
      + 'For personal dashboard requests emit blank GAIA panels. The user loads their data on demand. '
      + 'No URLs, HTML, scripts, secrets or direct actions. '
      + 'Never print UI JSON. Finish with one short sentence. Do not repeat adjustable totals, tables or quiz answers in chat. '
      + 'If validation fails, simplify and correct the layout once, then use Markdown. Do not discuss internal errors.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'revises', 'nodes'],
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 90 },
        revises: {
          type: 'string', enum: ['', 'previous'],
          description: 'Use previous only when the user asks to revise the last interactive answer. Return the full updated layout. Preserve control IDs, labels, defaults, slider ranges, steps and item labels exactly for unchanged controls. Use new IDs for different meanings or units. Otherwise use an empty string.',
        },
        nodes: {
          type: 'array', minItems: 1, maxItems: 48,
          description: 'Parents first, depth <= 6, <= 130 items total, <= 24 KiB. For unused fields use empty strings or arrays. '
            + 'Example linked nodes: [{"id":"count","kind":"slider","parent":"","label":"Seats","value":"3|1|6|1","items":[]},'
            + '{"id":"total","kind":"metric","parent":"","label":"Price · USD","value":"=20*{count}","items":[]}]. '
            + 'Tab and accordion sections are children with parent set to this container’s id. Each child label names its tab or section. '
            + 'Do not repeat section labels as items. Each control must be a node, never an item. '
            + 'A reminder button needs nonempty items. tasks is only for loading EXISTING tasks with items: [].',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'parent', 'kind', 'label', 'value', 'items'],
            properties: {
              id: { type: 'string', pattern: identifier.source, description: 'Unique short key. Reserve root.' },
              parent: {
                type: 'string', maxLength: 40,
                description: 'Use "" for every top-level node. For nested nodes, first include the parent row, column, grid, card, tabs or accordion in nodes, then use its exact id. The answer title is not a parent.',
              },
              kind: { type: 'string', enum: kinds, description: 'Use options for selectable cards, bars for bar charts, diagram for flow steps, quiz for flashcards, button for actions.' },
              label: { type: 'string', maxLength: 140, description: 'Short visible title, control label or metric with units e.g. Remaining · USD.' },
              value: {
                type: 'string', maxLength: 700,
                description: 'Text, or bind controls/metrics by {id}: Stay: {lodging} USD or =3000-{lodging}-1200 or =5*{rate}. '
                  + 'Arithmetic only + - * / ( ). Put all units in label, not in an =formula. Slider value must be initial|min|max|step e.g. 800|200|1600|50, with 1 to 1000000 steps and items: []. Checkbox true/false. For a list of checkboxes use checklist. '
                  + 'Select/options default must match an item value, not its label. Progress 0–100. Chart unit e.g. USD. Use one item per point and a single number or =formula per value. Tables include search. Use headings A|B|C and put cells in label, value, detail. '
                  + 'Button: suggested follow-up prompt or create_tasks for user review. GAIA panels: blank or text filter only.',
              },
              items: {
                type: 'array', maxItems: 16,
                description: 'Choices, chart points, rows, steps, questions or suggested reminders inside a button. Always [] for tasks, workflows, devices, approvals, media and image.',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['label', 'value', 'detail'],
                  properties: {
                    label: { type: 'string', minLength: 1, maxLength: 140, description: 'Option name, category, task title or question. Put prices in value only.' },
                    value: { type: 'string', maxLength: 180, description: 'Choice value, chart number or expression, second column, date or diagram target label.' },
                    detail: { type: 'string', maxLength: 360, description: 'Note, third column, task description or quiz answer to reveal.' },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
});

function invalidAnswer(reason = 'Check the allowed kinds, fields and references.', retryable = false): never {
  throw new ToolExecutionFailure('invalid_tool_arguments', retryable, 'not_executed',
    'Invalid interactive layout. ' + reason + ' Correct the layout once or answer directly in Markdown.');
}

function fields(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).length !== keys.length || !keys.every(key => Object.hasOwn(input, key))) {
    invalidAnswer();
  }
  return input as Record<string, unknown>;
}

const forbiddenContent = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|<\/?[a-z!][^>]*>|\]\s*\(|\/\/|www\.|\b(?:javascript|vbscript|mailto|file):|\bdata:[^\s]*,/iu;

function text(input: unknown, limit: number, required = false): string {
  if (typeof input !== 'string' || input.length > limit || forbiddenContent.test(input)) invalidAnswer();
  const clean = input.trim();
  if (required && !clean) invalidAnswer();
  return clean;
}

const parameters = schemas.present_ui.parameters;
const nodesSchema = parameters.properties.nodes;
const nodeFields = nodesSchema.items.properties;
const itemFields = nodeFields.items.items.properties;

function readItem(input: unknown) {
  const item = fields(input, nodeFields.items.items.required);
  return {
    label: text(item.label, itemFields.label.maxLength, true),
    value: text(item.value, itemFields.value.maxLength),
    detail: text(item.detail, itemFields.detail.maxLength),
  };
}

function readNode(input: unknown) {
  // Some tool APIs omit unused empty fields even when requested. Supply
  // neutral defaults only. Reject extra keys, nulls and unknown kinds.
  const node = fields(input && typeof input === 'object' && !Array.isArray(input)
    ? { parent: '', label: '', value: '', items: [], ...input } : input, nodesSchema.items.required);
  const id = text(node.id, 40, true);
  const parent = text(node.parent, 40);
  const { items } = node;
  // Normalize the singular spelling to the catalog's only bar chart kind.
  const kind = node.kind === 'bar' ? 'bars' : node.kind;
  if (!identifier.test(id) || id === 'prototype' || Object.hasOwn(Object.prototype, id)) invalidAnswer();
  if (typeof kind !== 'string' || !kinds.includes(kind)) invalidAnswer('Use only declared kinds. Selectable cards use options.');
  if (!Array.isArray(items) || items.length > nodeFields.items.maxItems) invalidAnswer();
  let label = text(node.label, nodeFields.label.maxLength);
  let value = text(node.value, nodeFields.value.maxLength);
  // Keep units out of the arithmetic parser. A metric with a currency
  // suffix remains numeric for formulas that reference its result.
  if (kind === 'metric' && value.startsWith('=')) {
    const unit = / ([A-Z]{3})$/.exec(value);
    if (unit) {
      if (!label.endsWith(unit[1])) label = text([label, unit[1]].filter(Boolean).join(' · '), nodeFields.label.maxLength);
      value = value.slice(0, unit.index).trimEnd();
    }
  }
  const rows = Array.from(items, readItem);

  // Some providers emit a slider's range as its single child. Accept it
  // only when the initial value agrees and the usual range checks pass.
  if (kind === 'slider' && rows.length === 1 && !value.includes('|')) {
    const range = rows[0].value;
    if (value && value !== range.split('|')[0]) invalidAnswer('Conflicting slider defaults.');
    return { id, parent, kind, label, value: range, items: [] };
  }

  // A group of checkbox rows has no single boolean value. Keep the initial
  // checked state under user control, just as for a declared checklist.
  if (kind === 'checkbox' && !value && rows.length) {
    return { id, parent, kind: 'checklist', label, value, items: rows };
  }
  // Accept a single nested follow-up as an editable draft only. Never infer
  // a reminder or other action from user text or a nested item.
  if (kind === 'button' && !value && rows.length === 1 && rows[0].value && rows[0].value !== 'create_tasks') {
    return { id, parent, kind, label: rows[0].label, value: rows[0].value, items: [] };
  }
  return { id, parent, kind, label, value, items: rows };
}

type AnswerNode = ReturnType<typeof readNode>;

// Some providers use root as a top-level marker, others name a real container root.
function normalizeRoot(nodes: AnswerNode[]) {
  let alias = '';
  const explicit = nodes.find(node => node.id === 'root');
  if (explicit) {
    const used = new Set(nodes.flatMap(node => [node.id, node.parent]));
    let index = 0;
    do { alias = 'root_' + ++index; } while (used.has(alias));
  }
  for (const node of nodes) {
    if (node.parent === 'root') node.parent = explicit && node !== explicit && containers.has(explicit.kind) ? alias : '';
    if (node.id === 'root') node.id = alias;
  }
}

function validateTree(nodes: AnswerNode[]) {
  const depths = new Map<string, number>([['', 0]]);
  const byId = new Map<string, AnswerNode>();
  for (const node of nodes) {
    const depth = depths.get(node.parent);
    if (byId.has(node.id)) invalidAnswer('Give each node a unique ID.');
    if (depth === undefined) {
      invalidAnswer('A parent is missing or is not an earlier container. Set parent to "" for each top-level node, or declare its container first.');
    }
    if (depth >= 6) invalidAnswer('Simplify the layout to six levels or fewer.');

    byId.set(node.id, node);
    if (containers.has(node.kind)) depths.set(node.id, depth + 1);
  }
  return byId;
}

function isDecimal(value: string) {
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) && Number.isFinite(Number(value));
}

function decimal(value: string) {
  const amount = Number(value);
  if (!isDecimal(value)) invalidAnswer();
  return amount;
}

function validateControl(node: AnswerNode) {
  const { kind, value, items } = node;
  if (kind === 'slider') {
    const parts = value.split('|').map(decimal);
    const [initial, min, max, step] = parts;
    // A native control may use a single-precision position. Keep adjacent
    // stops distinguishable and tolerate rounding at the decimal boundaries.
    const steps = (max - min) / step;
    if (parts.length !== 4 || min >= max || initial < min || initial > max || step <= 0
      || !Number.isFinite(steps) || steps < 1 - 1e-7 || steps > 1_000_000 + 1e-7) {
      invalidAnswer('Use initial|min|max|step with 1 to 1000000 slider steps and an empty items array.');
    }
  }
  if (kind === 'checkbox' && !['true', 'false'].includes(value)) invalidAnswer();
  if (kind === 'select' || kind === 'options') {
    const choices = new Set(items.map(item => item.value));
    if (!choices.size || choices.has('') || choices.size !== items.length) invalidAnswer();
    node.value ||= items[0].value;
    if (!choices.has(node.value)) {
      // Some models send the display label as the default. Resolve a single,
      // unambiguous match to the declared value. Never add a new choice.
      const label = node.value.toLowerCase();
      const matches = items.filter(item => item.label.toLowerCase() === label);
      if (matches.length !== 1) invalidAnswer('Use a listed option value as the default.');
      node.value = matches[0].value;
    }
  }
}

// Parse the limited arithmetic grammar directly. A substituted value is always a
// number, never part of the expression source, even for editable controls.
function arithmetic(source: string, reference: (id: string) => number): number {
  const token = /\s*(\d+\.?\d*|\.\d+|\{[A-Za-z][A-Za-z0-9_]{0,39}\}|[()+*/-])/y;
  const tokens: string[] = [];
  while (token.lastIndex < source.length) {
    const match = token.exec(source);
    if (!match) invalidAnswer();
    tokens.push(match[1]);
  }
  let index = 0;
  let operands = 0;
  function factor(): number {
    if (++operands > 128) invalidAnswer();
    const part = tokens[index++];
    if (!part) invalidAnswer();
    if (part === '-' || part === '+') return (part === '-' ? -1 : 1) * factor();
    if (part.startsWith('{')) return reference(part.slice(1, -1));
    if (part !== '(') return decimal(part);
    const result = sum();
    if (tokens[index++] !== ')') invalidAnswer();
    return result;
  }
  function product(): number {
    let result = factor();
    while (tokens[index] === '*' || tokens[index] === '/') {
      result = tokens[index++] === '*' ? result * factor() : result / factor();
    }
    return result;
  }
  function sum(): number {
    let result = product();
    while (tokens[index] === '+' || tokens[index] === '-') {
      result = tokens[index++] === '+' ? result + product() : result - product();
    }
    return result;
  }
  const result = sum();
  if (index !== tokens.length || !Number.isFinite(result)) invalidAnswer();
  return result;
}

// A copied default looks correct on first render but cannot respond to the selector.
// Ask the author to disambiguate it. Never infer a binding from matching amounts.
function validateChoiceFormulas(
  nodes: Map<string, AnswerNode>,
  references: ReadonlyMap<string, string | number>,
  numericReferences: ReadonlySet<string>,
) {
  const disconnected = new Map<number, string | null>();
  for (const node of nodes.values()) {
    if ((node.kind !== 'options' && node.kind !== 'select') || references.has(node.id)) continue;
    if (node.items.every(item => isDecimal(item.value))
      && node.items.some(item => Number(item.value) !== Number(node.value))) {
      const price = Number(node.value);
      disconnected.set(price, disconnected.has(price) ? null : node.id);
    }
  }

  for (const id of numericReferences) {
    const metric = nodes.get(id);
    if (metric?.kind !== 'metric' || !metric.value.startsWith('=')) continue;
    const literal = metric.value.slice(1).trim();
    if (!isDecimal(literal)) continue;
    const choice = disconnected.get(Number(literal));
    if (choice === undefined) continue;

    const binding = choice ? '={' + choice + '}' : '= followed by the intended choice ID in braces';
    invalidAnswer(`Metric ${id} matches an unused choice. Use ${binding} if linked or a plain number if fixed.`, true);
  }
}

function validateBindings(byId: Map<string, AnswerNode>) {
  const values = new Map<string, string | number>();
  const numericReferences = new Set<string>();
  const visiting = new Set<string>();
  function resolve(id: string): string | number {
    const cached = values.get(id);
    if (cached !== undefined) return cached;
    const node = byId.get(id);
    if (!node || (!controls.has(node.kind) && node.kind !== 'metric')) {
      invalidAnswer('Use only declared slider, option, select, checkbox, input, date or metric IDs in braces. Check each ID for an exact match.');
    }
    if (visiting.has(id)) invalidAnswer('Remove circular dependencies between metrics.');
    visiting.add(id);
    const result = node.kind === 'metric' ? evaluate(node.value, false)
      : node.kind === 'slider' ? decimal(node.value.split('|')[0]) : node.value;
    values.set(id, result);
    visiting.delete(id);
    return result;
  }
  function numeric(id: string): number {
    numericReferences.add(id);
    const result = resolve(id);
    if (result === 'true' || result === 'false') return Number(result === 'true');
    return typeof result === 'number' ? result : decimal(result);
  }
  function evaluate(value: string, requireNumber: boolean): string | number {
    // Resolve dependencies before parsing so nested metrics cannot stack parser frames.
    if (value.startsWith('=')) {
      for (const match of value.matchAll(/\{([A-Za-z]\w*)\}/g)) resolve(match[1]);
      return arithmetic(value.slice(1), numeric);
    }
    const binding = /^\{([A-Za-z]\w*)\}$/.exec(value);
    if (binding) return requireNumber ? numeric(binding[1]) : resolve(binding[1]);
    if (requireNumber) return decimal(value);
    const literal = value.replace(/\{([A-Za-z]\w*)\}/g, (_, id: string) => {
      resolve(id);
      return '';
    });
    if (/[{}]/.test(literal)) invalidAnswer();
    return value;
  }
  for (const node of byId.values()) {
    const { kind, value, items } = node;
    const captions = [node.label, ...items.flatMap(item => [item.label, item.detail])];
    for (const caption of captions) {
      for (const match of caption.matchAll(/\{([A-Za-z]\w*)\}/g)) resolve(match[1]);
    }
    if (controls.has(kind)) continue;
    const number = evaluate(value, kind === 'progress');
    if (kind === 'progress' && (Number(number) < 0 || Number(number) > 100)) invalidAnswer();
    for (const item of items) {
      if (charts.has(kind) && /[,;]/.test(item.value)) {
        invalidAnswer('Each chart item needs one numeric value or one formula starting with =. Use separate items for multiple points.');
      }
      const point = evaluate(item.value, charts.has(kind));
      if (kind === 'pie' && Number(point) < 0) invalidAnswer();
    }
  }

  validateChoiceFormulas(byId, values, numericReferences);
}

function validateNode(node: AnswerNode) {
  const { kind, items, value } = node;
  if (controls.has(kind)) {
    if ([value, ...items.map(item => item.value)].some(v => v.startsWith('=') || /[{}]/.test(v))) invalidAnswer();
    validateControl(node);
  }
  if (connected.has(kind) && items.length) {
    invalidAnswer('Connected panels need empty items. Use button with value create_tasks and items for proposed reminders.');
  }
  if ((charts.has(kind) || ['quiz', 'checklist', 'table', 'diagram', 'timeline'].includes(kind)) && !items.length) invalidAnswer();
  if (kind === 'quiz' && items.some(item => !item.detail)) invalidAnswer();
  if (kind === 'button' && (!value || (value === 'create_tasks' && !items.length))) {
    invalidAnswer('A button needs a follow-up question in value, or create_tasks plus at least one reminder in items.');
  }
}

function presentAnswer(input: unknown) {
  const answer = fields(input && typeof input === 'object' && !Array.isArray(input)
    ? { revises: '', ...input } : input, parameters.required);
  if (answer.revises !== '' && answer.revises !== 'previous') invalidAnswer();
  const title = text(answer.title, parameters.properties.title.maxLength, true);
  const list = answer.nodes;
  if (!Array.isArray(list) || list.length < nodesSchema.minItems || list.length > nodesSchema.maxItems) invalidAnswer();
  const nodes = Array.from(list, readNode);
  normalizeRoot(nodes);
  const byId = validateTree(nodes);
  nodes.forEach(validateNode);
  const result = { version: 2, title, nodes, ...(answer.revises && { revises: answer.revises }) };
  if (nodes.reduce((sum, node) => sum + node.items.length, 0) > maxItems
    || Buffer.byteLength(JSON.stringify(result)) > maxBytes) invalidAnswer();
  validateBindings(byId);
  return result;
}

export function interactiveAnswerTools(): ToolSpec[] {
  if (process.env.GAIA_A2UI_PREVIEW !== 'true') return [];
  return [{
    id: 'interactiveAnswers',
    description: 'Optional interactive answers in chat.',
    requiresExplicitSelection: true,
    functions: [{ schema: schemas.present_ui, handler: presentAnswer }],
  }];
}
