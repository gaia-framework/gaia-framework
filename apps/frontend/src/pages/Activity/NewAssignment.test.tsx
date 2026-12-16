import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NewAssignment from './NewAssignment';

const api = vi.hoisted(() => ({ propose: vi.fn(), get: vi.fn() }));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ activityService: api }) }));

const caps = {
  mode: 'execute' as const,
  enabled: true,
  frozen: false,
  policyRevision: 1,
  maxSteps: 16,
  context: true,
  reminders: true,
  selectedReminders: true,
  releases: true,
  drafts: true,
  workflows: true,
};

function openEditor(path = '/activity/new') {
  api.propose.mockResolvedValue({ id: 'proposal' });
  render(
    <MemoryRouter initialEntries={[path]}>
      <NewAssignment caps={caps} />
    </MemoryRouter>,
  );
}

function permission(value: string) {
  fireEvent.change(screen.getByLabelText('Permission'), { target: { value } });
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('Assignment limits', () => {
  it('keeps an explicit zero through read-only and reminder modes', async () => {
    openEditor();
    fireEvent.change(screen.getByLabelText(/What should GAIA/), { target: { value: 'Check release' } });
    permission('review');
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '0' } });
    permission('track');
    expect(screen.queryByRole('spinbutton')).toBeNull();
    permission('selected');
    expect(screen.getByRole('spinbutton')).toHaveValue(0);
    permission('release');
    fireEvent.click(screen.getByRole('button', { name: 'Review plan' }));
    await waitFor(() => expect(api.propose).toHaveBeenCalledWith(expect.objectContaining({ changeLimit: 0 })));
  });

  it('carries the change limit from a paused assignment without copying its authorization', async () => {
    api.get.mockResolvedValue({
      id: 'paused',
      revision: 5,
      objective: 'Wait for release',
      steps: [{ label: 'release owner/example v1.0.0' }],
      permission: 'release',
      changeLimit: 0,
    });
    openEditor('/activity/new?replace=paused');
    expect(await screen.findByRole('spinbutton')).toHaveValue(0);
    fireEvent.click(screen.getByRole('button', { name: 'Review plan' }));
    await waitFor(() =>
      expect(api.propose).toHaveBeenCalledWith(
        expect.objectContaining({
          permission: 'review',
          changeLimit: 0,
          replaces: { id: 'paused', revision: 5 },
        }),
      ),
    );
  });
});
