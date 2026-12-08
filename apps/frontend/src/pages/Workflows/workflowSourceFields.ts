import { createContext } from 'react';
import type {
  WorkflowCapabilities,
  WorkflowDefinition,
  WorkflowExpression,
  WorkflowNode,
  WorkflowValueSchema,
} from '@gaia-framework/browser-sdk';

export const SourceFields = createContext<{ input?: WorkflowValueSchema; outputs: Map<string, WorkflowValueSchema> }>({
  outputs: new Map(),
});

function literalSchema(value: unknown, depth = 0): WorkflowValueSchema | undefined {
  if (depth > 8) return undefined;
  if (value == null) return { type: 'null' };
  if (Array.isArray(value)) return { type: 'array', items: literalSchema(value[0], depth + 1) };
  switch (typeof value) {
    case 'number':
    case 'boolean':
    case 'string':
      return { type: typeof value as 'number' | 'boolean' | 'string' };
    case 'object': {
      const properties: Record<string, WorkflowValueSchema> = {};
      for (const [k, v] of Object.entries(value).slice(0, 128)) {
        const schema = literalSchema(v, depth + 1);
        if (schema) properties[k] = schema;
      }
      return { type: 'object', properties };
    }
    default:
      return undefined;
  }
}

export function workflowSourceFields(graph: WorkflowDefinition, caps: WorkflowCapabilities) {
  const cache = new Map<string, WorkflowValueSchema>();
  const visited = new Set<string>();
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const functions = new Map(caps.functions.map((fn) => [fn.name, fn.outputSchema]));
  function expression(expr?: WorkflowExpression): WorkflowValueSchema | undefined {
    if (!expr) return undefined;
    if ('literal' in expr) return literalSchema(expr.literal);
    if ('op' in expr) return { type: 'boolean' };
    let schema = expr.from === 'input' ? graph.inputSchema : output(nodes.get(expr.nodeId));
    for (const key of expr.path ?? []) schema = schema?.properties?.[key];
    return schema;
  }
  function output(node?: WorkflowNode): WorkflowValueSchema | undefined {
    if (!node || visited.has(node.id)) return node ? cache.get(node.id) : undefined;
    visited.add(node.id);
    let schema: WorkflowValueSchema | undefined;
    switch (node.kind) {
      case 'condition':
        schema = { type: 'boolean' };
        break;
      case 'decision':
        schema = { type: 'object', properties: { decision: { type: 'string' } } };
        break;
      case 'notification':
        schema = { type: 'object', properties: { notificationId: { type: 'string' } } };
        break;
      case 'agent':
        schema = {
          type: 'object',
          properties: {
            text: { type: 'string' },
            runId: { type: 'string' },
            conversationId: { type: 'string' },
            messageId: { type: 'string' },
            ...(node.resultSchema ? { data: node.resultSchema } : {}),
          },
        };
        break;
      case 'tool':
        schema = functions.get(node.function?.name);
        break;
      case 'transform':
      case 'output':
        schema = expression(node.value);
        break;
    }
    if (schema) cache.set(node.id, schema);
    return schema;
  }
  graph.nodes.forEach(output);
  return { input: graph.inputSchema, outputs: cache };
}
