import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import type { WorkflowDefinition, WorkflowExpression, WorkflowNode, WorkflowValueSchema } from './Workflow.js';
export { nextNode } from './Workflow.js';
import { isChildNode, planChildren, type ChildPlan } from './WorkflowChildren.js';

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (value === undefined || (typeof value === 'number' && !Number.isFinite(value)))
      throw new Error('Expected a JSON value');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  // Optional properties omitted on the HTTP wire have the same identity for SDK and internal callers.
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => compareOrdinalStrings(a, b));
  return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + canonicalJson(v)).join(',') + '}';
}
function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Expected a boolean condition');
  return value;
}
export function evaluate(expr: WorkflowExpression, input: unknown, outputs: Record<string, unknown>): unknown {
  if ('literal' in expr) return expr.literal;
  if ('from' in expr) {
    let value = expr.from === 'input' ? input : outputs[expr.nodeId!];
    for (const field of expr.path ?? []) {
      if (value === null || typeof value !== 'object' || !Object.hasOwn(value, field))
        throw new Error('A mapped field is missing');
      value = (value as Record<string, unknown>)[field];
    }
    if (value === undefined) throw new Error('A mapped value is missing');
    return value;
  }
  return applyOperator(
    expr.op,
    expr.args.map((arg) => evaluate(arg, input, outputs)),
  );
}
function applyOperator(op: Extract<WorkflowExpression, { op: string }>['op'], values: unknown[]): unknown {
  switch (op) {
    case 'eq':
      return canonicalJson(values[0]) === canonicalJson(values[1]);
    case 'not':
      return !boolean(values[0]);
    case 'and':
      return values.map(boolean).every(Boolean);
    case 'or':
      return values.map(boolean).some(Boolean);
    case 'lt':
    case 'gt': {
      const [left, right] = values;
      if (typeof left !== 'number' || typeof right !== 'number') throw new Error('Expected numeric operands');
      return op === 'lt' ? left < right : left > right;
    }
  }
}
export function matchesSchema(schema: WorkflowValueSchema | undefined, value: unknown): boolean {
  if (!schema) return true;
  switch (schema.type) {
    case 'null':
      return value === null;
    case 'array':
      return Array.isArray(value) && value.every((item) => matchesSchema(schema.items, item));
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const record = value as Record<string, unknown>;
      return (
        (schema.required ?? []).every((k) => Object.hasOwn(record, k)) &&
        Object.entries(schema.properties ?? {}).every(
          ([k, s]) => !Object.hasOwn(record, k) || matchesSchema(s, record[k]),
        )
      );
    }
    default:
      return typeof value === schema.type;
  }
}
export type NodePlan =
  | { kind: 'children'; plan: ChildPlan }
  | { kind: 'advance'; outcome: string; output: unknown }
  | { kind: 'complete'; output: unknown }
  | { kind: 'timer'; delayMs: number }
  | { kind: 'decision'; prompt: string; timeoutMs?: number }
  | { kind: 'effect'; effect: 'tool' | 'agent' | 'device' | 'notification'; input: Record<string, unknown> };
export function planNode(node: WorkflowNode, input: unknown, outputs: Record<string, unknown>): NodePlan {
  const read = (expr: WorkflowExpression) => evaluate(expr, input, outputs);
  if (isChildNode(node)) return { kind: 'children', plan: planChildren(node, read) };
  const args = (m: Record<string, WorkflowExpression>) =>
    Object.fromEntries(Object.entries(m).map(([k, v]) => [k, read(v)]));
  switch (node.kind) {
    case 'condition': {
      const v = boolean(read(node.when));
      return { kind: 'advance', outcome: String(v), output: v };
    }
    case 'transform':
      return { kind: 'advance', outcome: 'success', output: read(node.value) };
    case 'output':
      return { kind: 'complete', output: node.value ? read(node.value) : null };
    case 'decision':
      return { kind: 'decision', prompt: node.prompt, timeoutMs: node.timeoutMs };
    case 'timer':
      return { kind: 'timer', delayMs: node.delayMs };
    case 'notification':
      return { kind: 'effect', effect: 'notification', input: { title: read(node.title), body: read(node.body) } };
    case 'tool':
      return {
        kind: 'effect',
        effect: 'tool',
        input: {
          name: node.function.name,
          arguments: args(node.arguments),
          ...(node.accountSlot ? { accountSlot: node.accountSlot } : {}),
          requireApproval: node.requireApproval ?? false,
        },
      };
    case 'device':
      return {
        kind: 'effect',
        effect: 'device',
        input: { deviceId: node.deviceId, action: node.action, arguments: args(node.arguments) },
      };
    case 'agent': {
      return planAgent(node, read(node.prompt));
    }
  }
}
function planAgent(node: Extract<WorkflowNode, { kind: 'agent' }>, prompt: unknown): NodePlan {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Agent prompt must resolve to text');
  return {
    kind: 'effect',
    effect: 'agent',
    input: {
      prompt,
      ...(node.resultSchema ? { resultSchema: node.resultSchema } : {}),
      ...(node.model ? { model: node.model } : {}),
      ...(node.teamId ? { teamId: node.teamId, teamRevision: node.teamRevision } : {}),
      ...(node.assistantId ? { assistantId: node.assistantId } : {}),
      tools: node.tools ?? [],
    },
  };
}
export function completedOutput(definition: WorkflowDefinition, output: unknown) {
  if (!matchesSchema(definition.outputSchema, output)) throw new Error('Output does not match the published schema');
  return output;
}
