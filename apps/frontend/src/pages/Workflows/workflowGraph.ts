import type { WorkflowDefinition, WorkflowNode } from '@gaia-framework/browser-sdk';

export function countLabel(count: number, singular: string) {
  return count + ' ' + (count === 1 ? singular : singular + 's');
}

export const stepKinds = {
  tool: 'Tool',
  agent: 'Agent run',
  condition: 'Condition',
  decision: 'Human decision',
  timer: 'Delay',
  transform: 'Transform',
  device: 'Device action',
  output: 'Output',
  notification: 'Notification',
  subworkflow: 'Subworkflow',
  parallel: 'Parallel branches',
  forEach: 'For each item',
} as const;

// A saved draft can contain incomplete settings from other clients. Only render text.
function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

export function stepLabel(node: WorkflowNode) {
  return text(node.label);
}

// Long step names can start with the same two lines on a narrow card. Detect these
// once per graph change so the canvas and outline can identify each destination.
export function ambiguousStepLabels(nodes: WorkflowNode[]) {
  const first = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const node of nodes) {
    const label = stepLabel(node);
    if (!label) continue;

    const prefix = label.slice(0, 24).toLowerCase();
    const previous = first.get(prefix);
    if (previous === undefined) {
      first.set(prefix, node.id);
    } else {
      ambiguous.add(previous);
      ambiguous.add(node.id);
    }
  }
  return ambiguous;
}

export function stepTitle(node: WorkflowNode): string {
  const label = stepLabel(node);
  if (label) return label;
  const kind = Object.hasOwn(stepKinds, node.kind) ? stepKinds[node.kind] : node.kind;
  switch (node.kind) {
    case 'decision':
      return text(node.prompt) || kind;
    case 'tool':
      return text(node.function?.name) || kind;
    case 'device':
      return text(node.action) || kind;
    case 'output':
      return 'Return output';
    default:
      return kind;
  }
}

export function matchesStep(node: WorkflowNode, search: string) {
  return !search || [stepTitle(node), node.id, stepKinds[node.kind]].join(' ').toLowerCase().includes(search);
}

export function makeNode(kind: WorkflowNode['kind']): WorkflowNode {
  const id = kind + '-' + crypto.randomUUID().slice(0, 8);
  switch (kind) {
    case 'subworkflow':
      return { id, kind, workflowId: '', version: 1, input: { from: 'input' } };
    case 'parallel':
      return { id, kind, branches: [], join: 'all', maxConcurrency: 2 };
    case 'forEach':
      return { id, kind, workflowId: '', version: 1, items: { from: 'input' }, maxConcurrency: 2 };
    case 'notification':
      return { id, kind, title: { literal: '' }, body: { from: 'input' } };
    case 'tool':
      return { id, kind, function: { kind: 'registered', name: '' }, arguments: {} };
    case 'agent':
      return { id, kind, prompt: { literal: '' } };
    case 'device':
      return { id, kind, deviceId: '', action: '', arguments: {} };
    case 'decision':
      return { id, kind, prompt: 'Proceed?' };
    case 'condition':
      return { id, kind, when: { op: 'eq', args: [{ from: 'input' }, { literal: true }] } };
    case 'timer':
      return { id, kind, delayMs: 60000 };
    case 'transform':
      return { id, kind, value: { from: 'input' } };
    case 'output':
      return { id, kind, value: { from: 'input' } };
  }
}

export function ports(node?: WorkflowNode): string[] {
  if (!node) return [];
  switch (node.kind) {
    case 'condition':
      return ['true', 'false'];
    case 'decision':
      return node.timeoutMs ? ['approve', 'reject', 'timeout'] : ['approve', 'reject'];
    case 'output':
      return [];
    default:
      return ['success'];
  }
}

export function startGraph(): WorkflowDefinition {
  const node = makeNode('output');
  return { schemaVersion: 1, entry: node.id, nodes: [node], edges: [] };
}

export function connect(graph: WorkflowDefinition, from: string, outcome: string, to: string): WorkflowDefinition {
  const source = graph.nodes.find((node) => node.id === from);
  if (!ports(source).includes(outcome)) return graph;
  if (to && (from === to || !graph.nodes.some((node) => node.id === to))) return graph;

  const previous = graph.edges.find((edge) => edge.from === from && edge.outcome === outcome);
  if (!previous) {
    if (!to) return graph;
    return { ...graph, edges: [...graph.edges, { id: crypto.randomUUID(), from, outcome, to }] };
  }
  if (previous.to === to) return graph;

  const edges = to
    ? graph.edges.map((edge) => (edge === previous ? { ...edge, to } : edge))
    : graph.edges.filter((edge) => edge !== previous);
  return { ...graph, edges };
}

export function readable(value: string) {
  return value.replaceAll('_', ' ');
}
