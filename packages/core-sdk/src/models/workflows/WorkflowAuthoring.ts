import type {
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowExpression,
  WorkflowNode,
  WorkflowValueSchema,
} from './Workflow';

/** Builds portable JSON, preserving stable node IDs for every authoring surface. */
export function defineWorkflow(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
  options: Partial<Omit<WorkflowDefinition, 'nodes' | 'edges' | 'schemaVersion'>> = {},
): WorkflowDefinition {
  return { schemaVersion: 1, entry: nodes[0]?.id ?? '', ...options, nodes, edges };
}

function adjacency(nodes: Set<string>, edges: WorkflowEdge[]) {
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  for (const { from, to } of edges) {
    if (!nodes.has(from) || !nodes.has(to)) continue;
    if (!incoming.has(to)) incoming.set(to, []);
    if (!outgoing.has(from)) outgoing.set(from, []);
    incoming.get(to)!.push(from);
    outgoing.get(from)!.push(to);
  }
  return { incoming, outgoing };
}

/** A source must have completed on every path to the selected node, including merges. */
export function upstreamWorkflowNodes(graph: WorkflowDefinition, target: string): WorkflowNode[] {
  const nodes = new Set(graph.nodes.map((node) => node.id));
  if (!nodes.has(target) || !nodes.has(graph.entry) || target === graph.entry) return [];
  const { incoming, outgoing } = adjacency(nodes, graph.edges);
  const reachable = new Set<string>([graph.entry]);
  for (const id of reachable) for (const next of outgoing.get(id) ?? []) reachable.add(next);
  if (!reachable.has(target)) return [];
  const dominators = new Map(Array.from(reachable, (id) => [id, new Set(id === graph.entry ? [id] : reachable)]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of reachable) {
      if (id === graph.entry) continue;
      const parents = (incoming.get(id) ?? []).filter((parent) => reachable.has(parent));
      const current = dominators.get(id)!;
      for (const ancestor of current) {
        if (ancestor !== id && parents.some((parent) => !dominators.get(parent)!.has(ancestor))) {
          current.delete(ancestor);
          changed = true;
        }
      }
    }
  }
  return graph.nodes.filter((node) => node.id !== target && dominators.get(target)!.has(node.id));
}

export function workflowInput(...path: string[]): WorkflowExpression {
  return { from: 'input', path };
}

export function workflowStepOutput(nodeId: string, ...path: string[]): WorkflowExpression {
  return { from: 'step', nodeId, path };
}

export function workflowFieldPaths(schema?: WorkflowValueSchema): { path: string[]; type: string }[] {
  const result: { path: string[]; type: string }[] = [];
  function visit(current: WorkflowValueSchema, path: string[]) {
    if (path.length >= 12 || result.length >= 256) return;
    for (const [field, child] of Object.entries(current.properties ?? {})) {
      if (!child?.type || result.length >= 256) continue;
      const next = [...path, field];
      result.push({ path: next, type: child.type });
      visit(child, next);
    }
  }
  if (schema) visit(schema, []);
  return result;
}
