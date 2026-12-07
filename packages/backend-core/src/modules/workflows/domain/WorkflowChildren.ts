import type { WorkflowDefinition, WorkflowNode, WorkflowExpression } from './Workflow.js';
export interface WorkflowTarget {
  workflowId: string;
  version: number;
}
export interface ChildPlan {
  mode: 'single' | 'all' | 'any';
  maxConcurrency: number;
  members: (WorkflowTarget & { key: string; input: unknown })[];
}
export type ChildProgress =
  | { status: 'completed'; output: unknown }
  | { status: 'failed'; reason: string }
  | { status: 'waiting'; reference?: string }
  | { status: 'cancelled' };
export const childLimits = { members: 32, parallel: 8, depth: 5, descendants: 256 } as const;
export function childTargets(definition: WorkflowDefinition): WorkflowTarget[] {
  return definition.nodes.flatMap((n) => {
    if (n.kind === 'parallel') return n.branches;
    if (n.kind === 'subworkflow' || n.kind === 'forEach') return [{ workflowId: n.workflowId, version: n.version }];
    return [];
  });
}
export function isChildNode(
  n: WorkflowNode,
): n is Extract<WorkflowNode, { kind: 'forEach' | 'parallel' | 'subworkflow' }> {
  return n.kind === 'forEach' || n.kind === 'parallel' || n.kind === 'subworkflow';
}
export function planChildren(
  node: Extract<WorkflowNode, { kind: 'forEach' | 'parallel' | 'subworkflow' }>,
  read: (e: WorkflowExpression) => unknown,
): ChildPlan {
  if (node.kind === 'parallel')
    return {
      mode: node.join,
      maxConcurrency: node.maxConcurrency,
      members: node.branches.map((b) => ({
        key: b.id,
        workflowId: b.workflowId,
        version: b.version,
        input: read(b.input),
      })),
    };
  if (node.kind === 'subworkflow')
    return {
      mode: 'single',
      maxConcurrency: 1,
      members: [{ key: 'child', workflowId: node.workflowId, version: node.version, input: read(node.input) }],
    };
  const items = read(node.items);
  if (!Array.isArray(items) || items.length > childLimits.members) throw new Error('forEach requires a bounded array');
  return {
    mode: 'all',
    maxConcurrency: node.maxConcurrency,
    members: items.map((input, i) => ({ key: String(i), workflowId: node.workflowId, version: node.version, input })),
  };
}
