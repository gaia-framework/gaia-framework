import type { WorkflowDefinition, WorkflowNode, WorkflowResourceBindings } from '@gaia-framework/browser-sdk';

export default function VersionDifference({
  previous,
  draft,
  beforeLabel = 'Published version',
  publishedResources = {},
  resources = {},
}: {
  previous: WorkflowDefinition;
  draft: WorkflowDefinition;
  beforeLabel?: string;
  publishedResources?: WorkflowResourceBindings;
  resources?: WorkflowResourceBindings;
}) {
  const publishedNodes = new Map(previous.nodes.map((node) => [node.id, node]));
  const draftNodes = new Map(draft.nodes.map((node) => [node.id, node]));
  const names = new Set([...publishedNodes.keys(), ...draftNodes.keys()]);
  const changes: Array<{ id: string; label: string; before: unknown; after: unknown }> = [];
  for (const id of names) {
    const before = publishedNodes.get(id);
    const after = draftNodes.get(id);
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    changes.push(nodeDifference(id, before, after));
  }
  const labels = {
    entry: 'Entry step',
    edges: 'Connections',
    groups: 'Step groups',
    layout: 'Canvas layout',
    inputSchema: 'Input schema',
    outputSchema: 'Output schema',
  };
  for (const key of ['entry', 'edges', 'groups', 'layout', 'inputSchema', 'outputSchema'] as const) {
    if (JSON.stringify(previous[key]) !== JSON.stringify(draft[key]))
      changes.push({ id: key, label: labels[key], before: previous[key], after: draft[key] });
  }
  changes.push(...resourceDifferences(publishedResources, resources));

  return changes.length ? (
    <ul className="wf-diff">
      {changes.map((item) => (
        <li key={item.id}>
          <details>
            <summary>{item.label}</summary>
            <div className="wf-run-columns">
              {[
                [beforeLabel, item.before],
                ['Your draft', item.after],
              ].map(([label, value]) => (
                <div key={String(label)}>
                  <h4>{String(label)}</h4>
                  <pre>{value === undefined ? 'Absent' : JSON.stringify(value, null, 2)}</pre>
                </div>
              ))}
            </div>
          </details>
        </li>
      ))}
    </ul>
  ) : (
    <p className="wf-muted">The draft matches this version.</p>
  );
}

function resourceDifferences(previous: WorkflowResourceBindings, draft: WorkflowResourceBindings) {
  const changes = [];
  for (const key of new Set([...Object.keys(previous), ...Object.keys(draft)])) {
    const before = previous[key];
    const after = draft[key];
    if (before?.resourceId !== after?.resourceId || before?.kind !== after?.kind) {
      changes.push({ id: 'resource:' + key, label: 'Connected resource · ' + key, before, after });
    }
  }
  return changes;
}

function nodeDifference(id: string, before: WorkflowNode | undefined, after: WorkflowNode | undefined) {
  const changed = new Set<string>();
  if (before && after) {
    const oldFields = new Map(Object.entries(before)),
      newFields = new Map(Object.entries(after));
    for (const key of new Set([...oldFields.keys(), ...newFields.keys()])) {
      if (JSON.stringify(oldFields.get(key)) !== JSON.stringify(newFields.get(key))) changed.add(key);
    }
  }
  const fields = (node: WorkflowNode | undefined) =>
    node && changed.size ? Object.fromEntries(Object.entries(node).filter(([key]) => changed.has(key))) : node;
  return {
    id: 'node:' + id,
    label: (after?.label || before?.label || id) + ' · ' + (before && after ? 'Changed' : before ? 'Removed' : 'Added'),
    before: fields(before),
    after: fields(after),
  };
}
