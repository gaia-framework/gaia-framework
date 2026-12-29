import { useState } from 'react';
import { Button } from 'react-bootstrap';
import { countLabel, stepTitle } from './workflowGraph';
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
}: Readonly<{
  graph: WorkflowDefinition;
  selected: string;
  resetView: () => void;
  change: (graph: WorkflowDefinition) => void;
}>) {
  const [label, setLabel] = useState('');
  const groups = graph.groups ?? [];
  const step = graph.nodes.find((node) => node.id === selected);
  const currentGroup = groups.find((group) => group.nodeIds.includes(selected));
  const limitReached = groups.length >= 64;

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
    if (!name || limitReached) return;
    const group = { id: crypto.randomUUID(), label: name, nodeIds: step ? [step.id] : [] };
    const others = groups.map((g) => ({ ...g, nodeIds: g.nodeIds.filter((id) => id !== selected) }));
    change({ ...graph, groups: [...others, group] });
    setLabel('');
  }
  return (
    <details className="wf-groups">
      <summary>Step groups{groups.length > 0 && ' (' + groups.length + ')'}</summary>
      <p className="wf-group-help">Group related steps to collapse or expand them together in the designer.</p>
      {step && (
        <div className="wf-group-selection">
          <span>Selected step <strong>{stepTitle(step)}</strong></span>
          {groups.length > 0 && (
            <label className="wf-field">
              <span>Assigned group</span>
              <select value={currentGroup?.id ?? ''} onChange={(e) => assign(e.target.value)}>
                <option value="">Ungrouped</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>{group.label}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      <form
        className="wf-group-controls"
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <label className="wf-field">
          <span>New group name</span>
          <input
            value={label}
            placeholder="e.g. Release checks"
            maxLength={160}
            disabled={limitReached}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <Button type="submit" size="sm" variant="outline-primary" disabled={!label.trim() || limitReached}>
          Create group
        </Button>
      </form>
      <p className="wf-group-help">
        {limitReached ? 'This workflow has reached the limit of 64 groups.' :
          currentGroup ? <>Creating a group moves the selected step out of <strong>{currentGroup.label}</strong> and into the new group.</> :
          step ? 'The new group starts with the selected step.' : 'Select a step to add it after creating the group.'}
      </p>
      {groups.map((group) => (
        <div key={group.id} className="wf-group-controls wf-group-existing">
          <label className="wf-field">
            <span>Group name · {countLabel(group.nodeIds.length, 'step')}</span>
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
          <Button
            type="button"
            size="sm"
            variant="outline-secondary"
            aria-label={(group.collapsed ? 'Expand ' : 'Collapse ') + group.label}
            aria-expanded={!group.collapsed}
            onClick={() => {
              resetView();
              update(group.id, { collapsed: !group.collapsed });
            }}
          >
            {group.collapsed ? 'Expand' : 'Collapse'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline-secondary"
            title="Remove the group and keep its steps"
            aria-label={'Ungroup ' + group.label}
            onClick={() => change({ ...graph, groups: groups.filter((g) => g.id !== group.id) })}
          >
            Ungroup
          </Button>
        </div>
      ))}
    </details>
  );
}
