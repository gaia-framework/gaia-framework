import { z } from 'zod';
import { childLimits } from './WorkflowChildren.js';
import type {
  WorkflowDefinition,
  WorkflowDiagnostic,
  WorkflowExpression,
  WorkflowNode,
  WorkflowValueSchema,
} from './Workflow.js';

const safeKey = z
  .string()
  .min(1)
  .max(160)
  .refine((k) => !['__proto__', 'prototype', 'constructor'].includes(k), 'Reserved key');
const id = safeKey.regex(/^[a-zA-Z0-9_-]+$/);
const recursiveExpression: z.ZodType<WorkflowExpression> = z.lazy(() =>
  z.union([
    z.strictObject({ literal: z.json() }),
    z.strictObject({ from: z.literal('input'), path: z.array(safeKey).max(24).optional() }),
    z.strictObject({ from: z.literal('step'), nodeId: id, path: z.array(safeKey).max(24).optional() }),
    z
      .strictObject({
        op: z.enum(['eq', 'lt', 'gt', 'and', 'or', 'not']),
        args: z.array(recursiveExpression).min(1).max(16),
      })
      .refine(
        (e) => {
          if (e.op === 'not') {
            return e.args.length === 1;
          }
          if (['eq', 'lt', 'gt'].includes(e.op)) {
            return e.args.length === 2;
          }
          return true;
        },
        'Wrong operator arity',
      ),
  ]),
);
export const valueSchema: z.ZodType<WorkflowValueSchema> = z.lazy(() =>
  z.strictObject({
    type: z.enum(['object', 'array', 'string', 'number', 'boolean', 'null']),
    properties: z.record(safeKey, valueSchema).optional(),
    required: z.array(safeKey).max(128).optional(),
    items: valueSchema.optional(),
  }),
);
const retry = z
  .strictObject({
    maxAttempts: z.number().int().min(1).max(8),
    initialDelayMs: z.number().int().min(100).max(300000),
    maxDelayMs: z.number().int().min(100).max(900000).optional(),
  })
  .refine(
    (r) => r.maxDelayMs === undefined || r.maxDelayMs >= r.initialDelayMs,
    'Maximum retry delay is less than the initial delay',
  );
const base = { id, label: z.string().max(200).optional(), retry: retry.optional() };
const args = z.record(safeKey, recursiveExpression);
const duration = z
  .number()
  .int()
  .nonnegative()
  .max(365 * 86400000);
const target = { workflowId: safeKey, version: z.number().int().positive() };
const concurrency = z.number().int().min(1).max(childLimits.parallel);
const branches = z
  .array(z.strictObject({ id, ...target, input: recursiveExpression }))
  .min(1)
  .max(childLimits.members)
  .refine((items) => new Set(items.map((b) => b.id)).size === items.length, 'Parallel branch IDs must be unique');
const node = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.literal('output'), value: recursiveExpression.optional() }),
  z.strictObject({ ...base, kind: z.literal('transform'), value: recursiveExpression }),
  z.strictObject({ ...base, kind: z.literal('subworkflow'), ...target, input: recursiveExpression }),
  z.strictObject({
    ...base,
    kind: z.literal('forEach'),
    ...target,
    items: recursiveExpression,
    maxConcurrency: concurrency,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('parallel'),
    branches,
    join: z.enum(['all', 'any']),
    maxConcurrency: concurrency,
  }),
  z.strictObject({ ...base, kind: z.literal('condition'), when: recursiveExpression }),
  z.strictObject({ ...base, kind: z.literal('notification'), title: recursiveExpression, body: recursiveExpression }),
  z.strictObject({ ...base, kind: z.literal('timer'), delayMs: duration }),
  z.strictObject({
    ...base,
    kind: z.literal('decision'),
    prompt: z.string().trim().min(1).max(4000),
    timeoutMs: duration.optional(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('tool'),
    function: z.strictObject({ kind: z.literal('registered'), name: safeKey }),
    arguments: args,
    accountSlot: safeKey.optional(),
    requireApproval: z.boolean().optional(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('agent'),
    resultSchema: valueSchema.optional(),
    prompt: recursiveExpression,
    model: safeKey.optional(),
    assistantId: safeKey.optional(),
    teamId: z.uuid().optional(),
    teamRevision: z.number().int().positive().optional(),
    tools: z.array(safeKey).max(128).optional(),
  }).refine(step => !!step.teamId === !!step.teamRevision, 'Choose a team and its revision together.'),
  z.strictObject({ ...base, kind: z.literal('device'), deviceId: safeKey, action: safeKey, arguments: args }),
]);
export const workflowDefinitionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  entry: z.string().max(160),
  nodes: z.array(node).max(256),
  edges: z.array(z.strictObject({ id, from: id, outcome: safeKey, to: id })).max(1024),
  groups: z
    .array(
      z.strictObject({
        id,
        label: z.string().trim().min(1).max(160),
        nodeIds: z.array(id).max(256),
        collapsed: z.boolean().optional(),
      }),
    )
    .max(64)
    .optional(),
  layout: z.record(safeKey, z.strictObject({ x: z.number().finite(), y: z.number().finite() })).optional(),
  inputSchema: valueSchema.optional(),
  outputSchema: valueSchema.optional(),
});
/** Drafts retain partial step settings; the executable validator runs at publication. */
export const workflowDraftSchema = workflowDefinitionSchema.extend({
  nodes: z.array(z.object({ id, kind: safeKey }).catchall(z.json())).max(256),
});

export const resourceBindingsSchema = z.record(
  id,
  z.strictObject({
    kind: z.enum(['account', 'device']),
    resourceId: safeKey,
  }),
);

function isJsonContainer(v: unknown): v is object {
  return (
    typeof v === 'object' &&
    v !== null &&
    (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
  );
}
export function withinBudget(value: unknown, maxBytes = 262144): boolean {
  const pending: { v: unknown; depth: number }[] = [{ v: value, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const { v, depth } = pending.pop()!;
    if (++count > 20000 || depth > 32) return false;
    if (v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      continue;
    if (!isJsonContainer(v)) return false;
    for (const [k, item] of Object.entries(v)) {
      if (['__proto__', 'prototype', 'constructor'].includes(k)) return false;
      pending.push({ v: item, depth: depth + 1 });
    }
  }
  return new TextEncoder().encode(JSON.stringify(value)).length <= maxBytes;
}
export function allowedOutcomes(node: WorkflowNode): string[] {
  switch (node.kind) {
    case 'output':
      return [];
    case 'condition':
      return ['true', 'false'];
    case 'decision':
      return node.timeoutMs === undefined ? ['approve', 'reject'] : ['approve', 'reject', 'timeout'];
    default:
      return ['success'];
  }
}
function nodeExpressions(node: WorkflowNode): WorkflowExpression[] {
  switch (node.kind) {
    case 'subworkflow':
      return [node.input];
    case 'forEach':
      return [node.items];
    case 'parallel':
      return node.branches.map((b) => b.input);
    case 'notification':
      return [node.title, node.body];
    case 'condition':
      return [node.when];
    case 'agent':
      return [node.prompt];
    case 'transform':
      return [node.value];
    case 'output':
      return node.value ? [node.value] : [];
    case 'tool':
    case 'device':
      return Object.values(node.arguments);
    default:
      return [];
  }
}
function references(node: WorkflowNode): string[] {
  const exprs = nodeExpressions(node);
  const refs: string[] = [];
  for (const e of exprs) {
    if ('op' in e) exprs.push(...e.args);
    if ('from' in e && e.from === 'step') refs.push(e.nodeId!);
  }
  return refs;
}
export function validateWorkflow(candidate: unknown): { valid: boolean; diagnostics: WorkflowDiagnostic[] } {
  const fail = (message: string) => ({ valid: false, diagnostics: [{ path: '$', message }] });
  if (!withinBudget(candidate)) return fail('Definition exceeds JSON size, depth or type limits');
  const parsed = workflowDefinitionSchema.safeParse(candidate);
  if (!parsed.success)
    return {
      valid: false,
      diagnostics: parsed.error.issues.slice(0, 100).map((issue) => {
        const index = issue.path[0] === 'nodes' ? issue.path[1] : undefined;
        const nodes = (candidate as Partial<WorkflowDefinition> | null)?.nodes;
        const nodeId = typeof index === 'number' && Array.isArray(nodes) ? nodes[index]?.id : undefined;
        return { path: issue.path.join('.'), nodeId, message: issue.message };
      }),
    };
  const errors = graphDiagnostics(parsed.data);
  return { valid: errors.length === 0, diagnostics: errors };
}
function graphDiagnostics(graph: WorkflowDefinition): WorkflowDiagnostic[] {
  const errors: WorkflowDiagnostic[] = [];
  const map = new Map(graph.nodes.map((n) => [n.id, n]));
  const report = (path: string, message: string, nodeId?: string) =>
    errors.push({ path, message, ...(nodeId ? { nodeId } : {}) });
  if (!map.has(graph.entry)) report('entry', 'Choose an existing entry node');
  if (map.size !== graph.nodes.length) report('nodes', 'Node IDs must be unique');
  if (new Set(graph.edges.map((e) => e.id)).size !== graph.edges.length) report('edges', 'Edge IDs must be unique');
  validateGroups(graph, map, report);
  const structural = validateEdges(graph, map, report);
  if (errors.length) return errors;
  const paths = orderGraph(graph, report);
  if (!errors.length) validateReferences(paths, map, structural, report);
  return errors;
}
type Reporter = (path: string, message: string, nodeId?: string) => unknown;
function validateGroups(graph: WorkflowDefinition, nodes: Map<string, WorkflowNode>, report: Reporter) {
  const ids = new Set<string>();
  const assigned = new Set<string>();
  for (const group of graph.groups ?? []) {
    if (ids.has(group.id)) report('groups', 'Group IDs must be unique');
    ids.add(group.id);
    for (const member of group.nodeIds) {
      if (!nodes.has(member) || assigned.has(member))
        report('groups', 'Each group member must be an existing step assigned once', member);
      assigned.add(member);
    }
  }
}

function validateEdges(graph: WorkflowDefinition, map: Map<string, WorkflowNode>, report: Reporter) {
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!map.has(edge.from) || !map.has(edge.to)) {
      report('edges', 'Edge refers to an unknown node');
      continue;
    }
    const targets = incoming.get(edge.to) ?? [];
    targets.push(edge.from);
    incoming.set(edge.to, targets);
    const ports = outgoing.get(edge.from) ?? [];
    ports.push(edge.outcome);
    outgoing.set(edge.from, ports);
  }
  for (const n of graph.nodes) {
    const expected = allowedOutcomes(n);
    const actual = outgoing.get(n.id) ?? [];
    if (actual.length !== expected.length || expected.some((p) => !actual.includes(p)))
      report('edges', 'Expected exactly one edge for each outcome: ' + expected.join(', '), n.id);
  }
  return incoming;
}
function orderGraph(graph: WorkflowDefinition, report: Reporter) {
  const ordered: string[] = [];
  const visiting = new Set<string>();
  const done = new Set<string>();
  let cyclic = false;
  const visit = (key: string) => {
    if (visiting.has(key)) {
      cyclic = true;
      return;
    }
    if (done.has(key)) return;
    visiting.add(key);
    for (const e of graph.edges) if (e.from === key) visit(e.to);
    visiting.delete(key);
    done.add(key);
    ordered.push(key);
  };
  visit(graph.entry);
  if (cyclic) report('edges', 'Published workflows require an acyclic graph');
  for (const n of graph.nodes) if (!done.has(n.id)) report('nodes', 'Node is unreachable', n.id);
  return ordered.reverse();
}
function validateReferences(
  ordered: string[],
  map: Map<string, WorkflowNode>,
  incoming: Map<string, string[]>,
  report: Reporter,
) {
  const completed = new Map<string, Set<string>>();
  for (const key of ordered) {
    const parents = incoming.get(key) ?? [];
    const prior = new Set<string>(parents.length ? completed.get(parents[0]) : []);
    for (const p of parents.slice(1)) for (const k of prior) if (!completed.get(p)?.has(k)) prior.delete(k);
    for (const ref of references(map.get(key)!))
      if (!prior.has(ref)) report('nodes', 'Referenced step must have completed on every incoming path', key);
    prior.add(key);
    completed.set(key, prior);
  }
}
