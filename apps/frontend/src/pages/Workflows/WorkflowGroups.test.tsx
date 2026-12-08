import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import type { WorkflowDefinition } from '@gaia-framework/browser-sdk';
import { useWorkflowGroupView } from './useWorkflowGroupView';
import { WorkflowOutline } from './WorkflowOutline';
import { WorkflowGroups } from './WorkflowGroups';

it('creates a named group with the selected step by keyboard and preserves the graph when ungrouped', async () => {
  const original: WorkflowDefinition = {
    schemaVersion: 1,
    entry: 'a',
    nodes: [
      { id: 'a', kind: 'transform', label: 'Review order', value: { from: 'input' } },
      { id: 'b', kind: 'output' },
    ],
    edges: [{ id: 'a-b', from: 'a', outcome: 'success', to: 'b' }],
    groups: [{ id: 'old', label: 'Intake', nodeIds: ['a', 'b'] }],
  };
  const changed = vi.fn<(graph: WorkflowDefinition) => void>();
  function Editor() {
    const [graph, setGraph] = useState(original);
    return (
      <WorkflowGroups
        graph={graph}
        selected="a"
        resetView={() => {}}
        change={(next) => {
          setGraph(next);
          changed(next);
        }}
      />
    );
  }
  const user = userEvent.setup();
  render(<Editor />);
  await user.click(screen.getByText('Step groups (1)'));
  expect(screen.getByText('Review order')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Create group' })).toBeDisabled();
  await user.type(screen.getByLabelText('New group name'), 'Review{Enter}');
  expect(screen.getByRole('combobox', { name: 'Assigned group' })).toHaveDisplayValue('Review');
  expect(changed.mock.lastCall?.[0].groups?.map(group => group.nodeIds)).toEqual([['b'], ['a']]);
  await user.click(screen.getByRole('button', { name: 'Ungroup Review' }));
  expect(screen.getByRole('combobox', { name: 'Assigned group' })).toHaveDisplayValue('Ungrouped');
  expect(changed.mock.lastCall?.[0]).toEqual({ ...original, groups: [{ ...original.groups![0], nodeIds: ['b'] }] });
});

it('finds a member of a collapsed group and opens the view without editing the saved definition', async () => {
  const nodes = Array.from({ length: 14 }, (_, i) => ({ id: 'n' + i, kind: 'output' as const, label: 'Stage ' + i }));
  const graph: WorkflowDefinition = {
    schemaVersion: 1,
    entry: 'n0',
    nodes,
    edges: [],
    groups: [{ id: 'review', label: 'Review', nodeIds: nodes.slice(1).map(node => node.id), collapsed: true }],
  };
  const selected = vi.fn();
  function Outline() {
    const view = useWorkflowGroupView(graph);
    return (
      <WorkflowOutline
        graph={view.visible}
        fullGraph={graph}
        selected=""
        setSelected={id => {
          if (!view.reveal(id)) selected(id);
        }}
      />
    );
  }
  const user = userEvent.setup();
  render(<MemoryRouter><Outline /></MemoryRouter>);
  expect(screen.getByText('Review')).toBeInTheDocument();
  const search = screen.getByRole('searchbox', { name: 'Find a step' });
  await user.type(search, 'Stage 13');
  await user.click(screen.getByRole('button', { name: /Stage 13/ }));
  await user.clear(search);
  expect(selected).toHaveBeenCalledWith('n13');
  expect(screen.getByText('Stage 5')).toBeInTheDocument();
  expect(graph.groups?.[0].collapsed).toBe(true);
});
