import { useState } from 'react';
import { countLabel } from './workflowGraph';
import type { WorkflowDefinition, WorkflowNode } from '@gaia-framework/browser-sdk';

type Group = NonNullable<WorkflowDefinition['groups']>[number];
export const groupPrefix = '@group:';

export function projectGroups(graph: WorkflowDefinition, opened?: ReadonlySet<string>): WorkflowDefinition {
  const collapsed = (graph.groups ?? []).filter((group) => group.collapsed && !opened?.has(group.id));
  if (!collapsed.length) return graph;
  const membership = new Map(collapsed.flatMap((group) => group.nodeIds.map((id) => [id, group] as const)));
  const layout = { ...graph.layout };
  const seen = new Set<string>();
  const nodes: WorkflowNode[] = [];
  graph.nodes.forEach((node) => {
    const group = membership.get(node.id);
    const id = group ? groupPrefix + group.id : node.id;
    if (seen.has(id)) return;
    seen.add(id);
    const position = graph.layout?.[node.id];
    if (position) layout[id] = position;
    nodes.push(group ? { id, kind: 'output', label: group.label } : node);
  });
  function endpoint(id: string) {
    const group = membership.get(id);
    return group ? groupPrefix + group.id : id;
  }
  const edges = graph.edges
    .map((edge) => ({ ...edge, from: endpoint(edge.from), to: endpoint(edge.to) }))
    .filter((edge) => edge.from !== edge.to);
  return { ...graph, entry: endpoint(graph.entry), nodes, edges, layout };
}

export function WorkflowGroups({
  graph,
  selected,
  change,
  resetView,
}: {
  graph: WorkflowDefinition;
  selected: string;
  resetView: () => void;
  change: (graph: WorkflowDefinition) => void;
}) {
  const [label, setLabel] = useState('');
  const groups = graph.groups ?? [];
  const groupId = groups.find((group) => group.nodeIds.includes(selected))?.id ?? '';

  function update(id: string, values: Partial<Group>) {
    change({ ...graph, groups: groups.map((group) => (group.id === id ? { ...group, ...values } : group)) });
  }
  function assign(id: string) {
    const updated = groups.map((group) => ({
      ...group,
      nodeIds: group.nodeIds.filter((nodeId) => nodeId !== selected).concat(group.id === id ? [selected] : []),
    }));
    change({ ...graph, groups: updated });
  }
  function create() {
    const name = label.trim();
    if (!name || groups.length >= 64) return;
    const group = { id: crypto.randomUUID(), label: name, nodeIds: selected ? [selected] : [] };
    const others = groups.map((g) => ({ ...g, nodeIds: g.nodeIds.filter((id) => id !== selected) }));
    change({ ...graph, groups: [...others, group] });
    setLabel('');
  }
  return (
    <details className="wf-groups">
      <summary>Step groups{groups.length > 0 && ' (' + groups.length + ')'}</summary>
      <div className="wf-group-controls">
        <label>
          New group
          <input value={label} maxLength={160} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <button type="button" disabled={!label.trim() || groups.length >= 64} onClick={create}>
          Create group
        </button>
        {selected && groups.length > 0 && (
          <label>
            Group for selected step
            <select value={groupId} onChange={(e) => assign(e.target.value)}>
              <option value="">Ungrouped</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {groups.map((group) => (
        <div key={group.id} className="wf-group-controls">
          <label>
            Group name
            <input
              aria-label={'Rename ' + group.label}
              maxLength={160}
              key={group.label}
              defaultValue={group.label}
              onBlur={(e) => {
                const next = e.target.value.trim();
                if (next && next !== group.label) update(group.id, { label: next });
                else e.target.value = group.label;
              }}
            />
          </label>
          <button
            type="button"
            aria-expanded={!group.collapsed}
            onClick={() => {
              resetView();
              update(group.id, { collapsed: !group.collapsed });
            }}
          >
            {group.collapsed ? 'Expand' : 'Collapse'} · {countLabel(group.nodeIds.length, 'step')}
          </button>
          <button
            type="button"
            aria-label={'Ungroup ' + group.label}
            onClick={() => change({ ...graph, groups: groups.filter((g) => g.id !== group.id) })}
          >
            Ungroup
          </button>
        </div>
      ))}
    </details>
  );
}
