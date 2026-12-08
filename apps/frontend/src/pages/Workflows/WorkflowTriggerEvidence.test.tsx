import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { WorkflowExecution } from '@gaia-framework/browser-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowTriggerEvidence } from './WorkflowEvidence';

const { getBinding } = vi.hoisted(() => ({ getBinding: vi.fn() }));
vi.mock('../../hooks/useServices', () => {
  const services = { workflowsService: { getBinding } };
  return { useServices: () => services };
});

async function openEvidence(watcherCheckId?: string) {
  const execution = {
    workflowId: 'workflow',
    binding: { id: 'binding', generation: 1, sourceId: 'weather', eventId: 'delivery', watcherCheckId },
  } as WorkflowExecution;
  render(<MemoryRouter><WorkflowTriggerEvidence execution={execution} /></MemoryRouter>);
  await userEvent.setup().click(screen.getByText('Trigger evidence'));
}

describe('Watcher source evidence', () => {
  beforeEach(() => getBinding.mockReset());

  it('opens a captured check independently of the item delivery ID and current binding', async () => {
    await openEvidence('original-check');
    expect(screen.getByRole('link', { name: 'Open Watcher check' }))
      .toHaveAttribute('href', '/watchers?watcher=weather&check=original-check');
    expect(getBinding).not.toHaveBeenCalled();
  });

  it.each([
    ['per-match', 'Open Watcher check', '/watchers?watcher=weather&check=delivery'],
    ['per-item', 'Open Watcher history', '/watchers?watcher=weather'],
  ])('resolves legacy %s evidence using the owned binding', async (mode, label, href) => {
    getBinding.mockResolvedValue({ source: { kind: 'watcher', id: 'weather', mode } });
    await openEvidence();
    expect(await screen.findByRole('link', { name: label })).toHaveAttribute('href', href);
  });
});
