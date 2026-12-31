import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WorkflowDefinition } from '@gaia-framework/browser-sdk';
import { ambiguousStepLabels, matchesStep, stepLabel, stepTitle } from './workflowGraph';

interface Props {
  graph: WorkflowDefinition;
  fullGraph: WorkflowDefinition;
  selected: string;
  setSelected: (id: string) => void;
}

export function WorkflowOutline({ graph: projected, fullGraph, selected, setSelected }: Readonly<Props>) {
  const [search, setSearch] = useState('');
  const searchId = useId();
  const list = useRef<HTMLOListElement>(null);
  const current = useRef<HTMLLIElement>(null);
  const searchable = fullGraph.nodes.length > 12;
  const query = searchable ? search.trim().toLowerCase() : '';
  const graph = query ? fullGraph : projected;
  const ambiguous = useMemo(() => ambiguousStepLabels(graph.nodes), [graph.nodes]);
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

  // Storage order reflects when a step was added. Follow connections from the entry instead.
  const ordered = useMemo(() => {
    const pending = new Set([graph.entry]);
    const steps: WorkflowDefinition['nodes'] = [];
    for (const id of pending) {
      const node = nodes.get(id);
      if (!node) continue;
      steps.push(node);
      for (const edge of routes.get(id) ?? []) pending.add(edge.to);
    }
    return steps.concat(graph.nodes.filter((node) => !pending.has(node.id)));
  }, [graph.entry, graph.nodes, nodes, routes]);

  const visible = ordered
    .map((node, index) => ({ node, index }))
    .filter(({ node }) => matchesStep(node, query));

  // Keep navigation local to the outline. Scrolling the whole page would hide its toolbar.
  useLayoutEffect(() => {
    if (query && list.current) list.current.scrollTop = 0;
  }, [query]);

  useLayoutEffect(() => {
    const area = list.current;
    const row = current.current;
    if (!area || !searchable || query) return;
    if (!row) {
      area.scrollTop = 0;
    } else if (row.offsetTop < area.scrollTop || row.offsetTop + row.offsetHeight > area.scrollTop + area.clientHeight) {
      area.scrollTop = row.offsetTop - (area.clientHeight - row.offsetHeight) / 2;
    }
  }, [query, searchable, selected]);

  function stepCaption(id: string) {
    if (id.startsWith('@group:')) return 'Expand group';
    return (graph.entry === id ? 'Entry · ' : '') + id;
  }

  return (
    <>
      {searchable && (
        <div className="wf-field wf-outline-search">
          <div>
            <label htmlFor={searchId}>Find a step</label>
            <small role="status">{visible.length} of {ordered.length}</small>
          </div>
          <input
            id={searchId}
            type="search"
            placeholder="Search by name, type or ID"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      )}
      <ol ref={list} className="wf-outline" aria-label="Workflow outline">
        {visible.map(({ node, index }) => (
          <li
            key={node.id}
            ref={selected === node.id ? current : undefined}
            className={selected === node.id ? 'is-selected' : undefined}
          >
            <button
              className="wf-outline-step"
              type="button"
              aria-label={stepTitle(node) + ' ' + stepCaption(node.id)}
              aria-pressed={selected === node.id}
              onClick={() => setSelected(node.id)}
            >
              <span aria-hidden="true" className="wf-outline-index">
                {index + 1}
              </span>
              <span className="wf-outline-caption">
                <strong>{stepTitle(node)}</strong>
                <small>{stepCaption(node.id)}</small>
              </span>
            </button>
            {(routes.get(node.id) ?? []).map((edge) => {
              const target = nodes.get(edge.to);
              const title = target ? stepTitle(target) : 'Unavailable step';
              const showId = !target || !stepLabel(target) || ambiguous.has(edge.to);
              const caption = showId ? title + ' · ' + edge.to : title;
              return (
                <button
                  type="button"
                  key={edge.id}
                  className="wf-outline-route"
                  aria-label={edge.outcome + ' to ' + caption}
                  disabled={!target}
                  onClick={() => {
                    setSearch('');
                    setSelected(edge.to);
                  }}
                >
                  <span>{edge.outcome}</span>
                  <span aria-hidden="true">→</span>
                  <span>{caption}</span>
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
