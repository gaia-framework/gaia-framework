import { useId, useMemo, useState } from 'react';
import type { WorkflowDefinition } from '@gaia-framework/browser-sdk';
import { stepKinds } from './workflowGraph';

interface Props {
  graph: WorkflowDefinition;
  fullGraph: WorkflowDefinition;
  selected: string;
  setSelected: (id: string) => void;
}

export function WorkflowOutline({ graph: projected, fullGraph, selected, setSelected }: Props) {
  const [search, setSearch] = useState('');
  const searchId = useId();
  const searchable = fullGraph.nodes.length > 12;
  const query = searchable ? search.trim().toLowerCase() : '';
  const graph = query ? fullGraph : projected;
  const nodes = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph.nodes]);
  const routes = useMemo(() => {
    const bySource = new Map<string, WorkflowDefinition['edges']>();
    for (const edge of graph.edges) {
      const list = bySource.get(edge.from);
      if (list) list.push(edge);
      else bySource.set(edge.from, [edge]);
    }
    return bySource;
  }, [graph.edges]);

  const visible = graph.nodes
    .map((node, index) => ({ node, index }))
    .filter(
      ({ node }) => !query || [node.label, node.id, stepKinds[node.kind]].join(' ').toLowerCase().includes(query),
    );

  return (
    <>
      {searchable && (
        <div className="wf-outline-search">
          <label htmlFor={searchId}>Find a step</label>
          <input id={searchId} type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
      )}
      <ol className="wf-outline" aria-label="Workflow outline">
        {visible.map(({ node, index }) => (
          <li key={node.id} className={selected === node.id ? 'is-selected' : undefined}>
            <button
              className="wf-outline-step"
              type="button"
              aria-pressed={selected === node.id}
              onClick={() => setSelected(node.id)}
            >
              <span aria-hidden="true" className="wf-outline-index">
                {index + 1}
              </span>
              <span className="wf-outline-caption">
                <strong>{node.label || stepKinds[node.kind]}</strong>
                <small>
                  {node.id.startsWith('@group:')
                    ? 'Expand group'
                    : (graph.entry === node.id ? 'Entry · ' : '') + node.id}
                </small>
              </span>
            </button>
            {(routes.get(node.id) ?? []).map((edge) => {
              const target = nodes.get(edge.to);
              return (
                <button
                  type="button"
                  key={edge.id}
                  className="wf-outline-route"
                  disabled={!target}
                  onClick={() => {
                    setSearch('');
                    setSelected(edge.to);
                  }}
                >
                  <span>{edge.outcome}</span>
                  <span aria-hidden="true">→</span>
                  <span>{target?.label || edge.to}</span>
                </button>
              );
            })}
          </li>
        ))}
      </ol>
      {query && !visible.length && <p className="wf-empty">No matching steps.</p>}
    </>
  );
}
