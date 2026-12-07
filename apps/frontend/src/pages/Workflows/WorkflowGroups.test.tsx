import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import type { WorkflowDefinition } from '@gaia-framework/browser-sdk';
import { useWorkflowGroupView } from './useWorkflowGroupView';
import { WorkflowOutline } from './WorkflowOutline';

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
