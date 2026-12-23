import type { ContextType } from 'react';
import { WorkflowTemplateFields } from './WorkflowTemplateFields';
import { readTemplate } from './workflowTemplateFile';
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

it('requires a destination team and binds its current revision on template import', async () => {
  const capabilities = vi.fn().mockResolvedValue({
    enabled: true, coordinationVersion: 2,
    presets: [{ id: 'team', name: 'Readers', revision: 3, projectId: 'current' }],
  });
  const service = { subagentsService: { teams: { client: { capabilities } } } };
  const file = {
    format: 'gaia.workflow.template', formatVersion: 1, name: 'Research',
    definition: { schemaVersion: 1, entry: 'review', nodes: [{ id: 'review', kind: 'agent' }], edges: [] },
    slots: [
      { id: 'slot-1', label: 'Team', path: ['nodes', '0', 'teamId'], type: 'string' },
      { id: 'slot-2', label: 'Revision', path: ['nodes', '0', 'teamRevision'], type: 'number' },
    ],
  };
  expect(() => readTemplate(JSON.stringify({ ...file, slots: file.slots.slice(0, 1) }))).toThrow(/revision/);
  const template = readTemplate(JSON.stringify(file));
  const change = vi.fn();
  render(<ServicesContext.Provider value={service as unknown as ContextType<typeof ServicesContext>}>
    <WorkflowTemplateFields template={template} project="current" values={{}} change={change} />
  </ServicesContext.Provider>);
  const picker = await screen.findByLabelText('Agent team');
  expect(picker).toBeRequired();
  expect(screen.getByText('Choose a saved team')).toBeDisabled();
  fireEvent.change(picker, { target: { value: 'team' } });
  expect(change).toHaveBeenCalledWith({ 'slot-1': 'team', 'slot-2': '3' });
});
