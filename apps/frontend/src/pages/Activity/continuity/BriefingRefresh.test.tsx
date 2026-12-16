import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Briefing from './Briefing';

const api = vi.hoisted(() => ({ continuity: vi.fn(), updateContinuity: vi.fn() }));
vi.mock('../../../hooks/useAssistant', () => ({ useAssistant: () => ({ assistants: [] }) }));
vi.mock('../../../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ id: 'work', name: 'Work' }] }),
}));
vi.mock('../../../hooks/useServices', () => ({
  useServices: () => ({ activityService: api }),
}));
vi.mock('../../Insights/timeZones', async (original) => ({
  ...(await original<typeof import('../../Insights/timeZones')>()),
  deviceZone: () => 'America/New_York',
}));

const goal = {
  id: 'winter',
  title: 'Schedule',
  completed: 0,
  milestones: ['First check', 'Second check'],
  next: 'First check',
  status: 'active',
  assignmentIds: [],
};
const plan = {
  id: 'draft',
  title: 'Prepare',
  steps: ['Check the calendar'],
  permission: 'track',
  explanation: [],
  preserved: [],
  removed: [],
};
const state = {
  revision: 1,
  asOf: '2027-01-03T00:00:00.000Z',
  partial: [],
  items: [],
  total: 0,
  learning: false,
  alerts: 'inbox',
  goals: [goal],
  routines: [],
  suggestions: [],
  lessons: [],
  plan,
};

function view(update: number) {
  return (
    <MemoryRouter>
      <Briefing scope={{}} update={update} destination={() => '/activity'} />
    </MemoryRouter>
  );
}

describe('Editing a briefing during refresh', () => {
  beforeEach(() => {
    api.continuity.mockResolvedValue(state);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });
  it('keeps completed objectives accessible below planning and describes the full review count', async () => {
    api.continuity.mockResolvedValue({
      ...state,
      total: 6,
      goals: [{ ...goal, status: 'completed', completed: 2, next: undefined }],
    });
    render(view(0));
    const completed = await screen.findByText('Completed objectives (1)');
    expect(screen.getByText('Mark all 6 reviewed')).toBeTruthy();
    expect(completed.closest('details')?.open).toBe(false);
    fireEvent.click(completed);
    expect(screen.getByText('Schedule')).toBeTruthy();
    expect(screen.queryByText('Complete milestone')).toBeNull();
  });

  it('expires a confirmation when another device advances the milestone', async () => {
    const { rerender } = render(view(0));
    fireEvent.click(await screen.findByText('Complete milestone'));
    expect(screen.getByText(/Confirm this milestone is done.*First check/)).toBeTruthy();
    const next = { ...goal, next: 'Second check', completed: 1 };
    api.continuity.mockResolvedValue({ ...state, goals: [next], revision: 2 });
    rerender(view(1));
    await screen.findByText('Next · Second check');
    expect(screen.queryByText('Confirm')).toBeNull();
    expect(api.updateContinuity).not.toHaveBeenCalled();
  });

  it('keeps the local copy separate from a new draft and requires deliberate dismissal', async () => {
    const { rerender } = render(view(0));
    fireEvent.change(await screen.findByLabelText('Steps'), { target: { value: 'My edits' } });
    const replacement = { ...plan, id: 'new', steps: ['Other device'] };
    api.continuity.mockResolvedValue({ ...state, revision: 2, plan: replacement });
    rerender(view(1));
    const copy = (await screen.findByLabelText('Your edited outline')) as HTMLTextAreaElement;
    expect(copy.readOnly).toBe(true);
    expect(copy.value).toContain('My edits');
    expect(screen.queryByText('Continue to approval')).toBeNull();
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const discard = screen.getByText('Discard edits and show current draft');
    fireEvent.click(discard);
    expect(screen.getByLabelText('Your edited outline')).toBeTruthy();
    fireEvent.click(discard);
    expect(screen.getByDisplayValue('Other device')).toBeTruthy();
    expect(api.updateContinuity).not.toHaveBeenCalled();
  });

  it('drops the editable copy when access is revoked', async () => {
    const { rerender } = render(view(0));
    fireEvent.change(await screen.findByLabelText('Steps'), { target: { value: 'Local text' } });
    api.continuity.mockRejectedValueOnce({ status: 403 });
    rerender(view(1));
    await screen.findByText(/Couldn’t load this briefing/);
    rerender(view(2));
    await screen.findByDisplayValue('Check the calendar');
    expect(screen.queryByDisplayValue('Local text')).toBeNull();
  });

  it('can cancel leaving an edited draft while still allowing a new tab', async () => {
    render(view(0));
    fireEvent.change(await screen.findByLabelText('Plan title'), { target: { value: 'Typed here' } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const select = screen.getByLabelText('Project') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'work' } });
    expect(select.value).toBe('');
    const link = screen.getByText('Insights settings');
    fireEvent.click(link);
    expect(confirm).toHaveBeenCalledTimes(2);
    link.addEventListener('click', (event) => event.preventDefault(), { once: true });
    fireEvent.click(link, { ctrlKey: true });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(screen.getByDisplayValue('Typed here')).toBeTruthy();
  });

  it('validates the local target across both clock changes and submits one unambiguous instant', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-01-01T00:00:00Z'));
    render(view(0));
    fireEvent.click(await screen.findByLabelText('Track across multiple assignments'));
    fireEvent.change(screen.getByLabelText(/accomplish/), { target: { value: 'Schedule' } });
    fireEvent.change(screen.getByLabelText('Milestones'), { target: { value: 'Check' } });
    const target = screen.getByLabelText(/Target in your local time/);
    const save = screen.getByText('Save objective') as HTMLButtonElement;
    for (const value of ['2026-12-01T12:30', '2027-03-14T02:30', '2027-11-07T01:30']) {
      fireEvent.change(target, { target: { value } });
      expect(save.disabled).toBe(true);
    }
    api.updateContinuity.mockResolvedValue({ ...state, revision: 2 });
    fireEvent.change(target, { target: { value: '2027-11-07T02:30' } });
    fireEvent.click(save);
    await screen.findByText('Changes saved.');
    expect(api.updateContinuity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'objective',
        targetAt: '2027-11-07T07:30:00.000Z',
      }),
    );
  });
});
