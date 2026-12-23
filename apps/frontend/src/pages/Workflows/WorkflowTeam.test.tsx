import type { ContextType } from 'react';
import type { WorkflowNode } from '@gaia-framework/browser-sdk';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ServicesContext } from '../../contexts/ServicesContext';
import { WorkflowTeam } from './WorkflowTeam';

it('keeps the saved workflow pin on failure and offers only compatible revisions on retry', async () => {
  const capabilities = vi.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce({
    enabled: true, coordinationVersion: 2, presets: [
      { id: 'first', name: 'Readers', revision: 3, projectId: 'current' },
      { id: 'second', name: 'Other', revision: 2, projectId: 'other' },
      { id: 'third', name: 'Global', revision: 4 },
    ],
  });
  const service = { subagentsService: { teams: { client: { capabilities } } } };
  const node = { kind: 'agent', teamId: 'first', teamRevision: 2 } as Extract<WorkflowNode, { kind: 'agent' }>;
  const update = vi.fn();
  render(<ServicesContext.Provider value={service as unknown as ContextType<typeof ServicesContext>}>
    <WorkflowTeam node={node} update={update} projectId="current" />
  </ServicesContext.Provider>);
  expect(screen.getByRole('status')).toHaveTextContent('Checking saved team');
  fireEvent.click(await screen.findByText('Retry'));
  const picker = await screen.findByLabelText('Agent team');
  expect(screen.getByText('Saved revision unavailable')).toBeDisabled();
  expect(screen.queryByText(/Other ·/)).toBeNull();
  expect(screen.getByText(/Global · v4/)).toBeVisible();
  expect(update).not.toHaveBeenCalled();
  fireEvent.change(picker, { target: { value: 'first' } });
  expect(update).toHaveBeenCalledWith({ ...node, teamRevision: 3 });
});
