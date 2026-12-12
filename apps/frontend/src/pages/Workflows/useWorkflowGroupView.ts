import { useMemo } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import type { WorkflowDefinition } from '@gaia-framework/browser-sdk';
import { groupPrefix, projectGroups } from './WorkflowGroups';

export function useWorkflowGroupView(graph: WorkflowDefinition) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const allOpen = params.get('groups') === 'expanded';
  const opened = useMemo(() => new Set(params.getAll('group')), [params]);
  const visible = useMemo(() => allOpen ? graph : projectGroups(graph, opened), [allOpen, graph, opened]);
  const collapsed = (graph.groups ?? []).filter(group => group.collapsed && group.nodeIds.length > 0);
  const hiddenGroups = allOpen ? [] : collapsed.filter(group => !opened.has(group.id));
  const hiddenCount = hiddenGroups.reduce((count, group) => count + group.nodeIds.length, 0);

  function update(change: (query: URLSearchParams) => void) {
    setParams(current => {
      const next = new URLSearchParams(current);
      change(next);
      return next;
    }, { replace: true, preventScrollReset: true, state });
  }

  function setAll(expand: boolean) {
    update(next => {
      next.delete('group');
      if (expand) next.set('groups', 'expanded');
      else next.delete('groups');
    });
  }

  function reveal(id: string) {
    const group = hiddenGroups.find(item => groupPrefix + item.id === id || item.nodeIds.includes(id));
    if (group) update(next => next.append('group', group.id));
    return id.startsWith(groupPrefix);
  }

  return { visible, hiddenCount, hiddenGroups, collapsed, initialFit: params.get('zoom') === 'fit', reveal, setAll };
}
