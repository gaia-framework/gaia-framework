import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ActivityPage from './ActivityPage';

const api = vi.hoisted(() => ({
  capabilities: vi.fn(),
  continuity: vi.fn(),
  propose: vi.fn(),
  list: vi.fn(),
}));
vi.mock('../../hooks/useAssistant', () => ({
  useAssistant: () => ({ assistants: [{ id: 'assistant01', name: 'Atlas' }] }),
}));
vi.mock('../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ id: 'project01', name: 'Orchard' }] }),
}));
vi.mock('../../hooks/useServices', () => ({
  useServices: () => ({ activityService: api }),
}));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ currentUser: { id: 'owner' } }) }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));

function CurrentRoute() {
  const route = useLocation();
  return <output>{route.pathname + route.search}</output>;
}

function open(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <CurrentRoute />
      <Routes>
        <Route path="/activity/:id?" element={<ActivityPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('Activity destination and navigation', () => {
  beforeEach(() => {
    api.capabilities.mockResolvedValue({ enabled: true, mode: 'observe', context: false, maxSteps: 16 });
    api.continuity.mockResolvedValue({
      revision: 1,
      total: 0,
      partial: [],
      items: [],
      goals: [],
      lessons: [],
      learning: false,
      alerts: 'inbox',
      routines: [],
      suggestions: [],
    });
    api.list.mockResolvedValue({
      items: [],
      partial: [],
      needsYou: 0,
      active: 0,
      asOf: '2027-01-01T00:00:00Z',
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  it('keeps the project and assistant on a new assignment without copying unrelated parameters', async () => {
    open('/activity?section=briefing&projectId=project01&assistantId=assistant01&from=ignore');
    fireEvent.click(await screen.findByText('Delegate a goal'));
    await screen.findByText('/activity/new?projectId=project01&assistantId=assistant01');
    await screen.findByText('Destination · Orchard · Atlas');
    api.propose.mockRejectedValueOnce(new Error('Simulated outage'));
    fireEvent.change(screen.getByLabelText(/What should GAIA/), { target: { value: 'Check release' } });
    fireEvent.click(screen.getByText('Review plan'));
    await screen.findByText('Simulated outage');
    expect(api.propose).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'project01',
        assistantId: 'assistant01',
      }),
    );
  });

  it('keeps unsaved text on cancellation and can return to the original history tab', async () => {
    open('/activity?section=briefing');
    const form = await screen.findByLabelText(/accomplish/);
    fireEvent.change(form, { target: { value: 'Keep this draft' } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(screen.getByText('History'));
    expect(screen.getByDisplayValue('Keep this draft')).toBeTruthy();
    expect(api.list).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('History'));
    await screen.findByText('/activity?section=history');
    expect(confirm).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(api.list).toHaveBeenCalledWith('history', undefined, expect.anything()));
  });

  it('retains the original Now, Monitoring and History views with delegation disabled', async () => {
    api.capabilities.mockResolvedValue({ enabled: false });
    open('/activity');
    for (const name of ['Now', 'Monitoring', 'History']) {
      if (name !== 'Now') fireEvent.click(screen.getByText(name));
      await waitFor(() =>
        expect(api.list).toHaveBeenCalledWith(name.toLowerCase(), undefined, expect.anything()),
      );
      expect(screen.queryByText('Briefing')).toBeNull();
      expect(screen.queryByText('Delegate a goal')).toBeNull();
    }
    expect(api.continuity).not.toHaveBeenCalled();
  });
});
