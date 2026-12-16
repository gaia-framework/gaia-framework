import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Briefing from './Briefing';

const api = vi.hoisted(() => ({ continuity: vi.fn(), updateContinuity: vi.fn(), sources: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({
  useServices: () => ({ activityService: api, insightsService: api }),
}));
const state = {
  revision: 4,
  asOf: '2027-01-03T00:00:00.000Z',
  partial: [],
  items: [],
  total: 0,
  learning: false,
  alerts: 'inbox',
  goals: [],
  routines: [],
  suggestions: [],
  lessons: [],
};

function open(value: object = state) {
  api.sources.mockResolvedValue({ sources: [] });
  api.continuity.mockResolvedValue(value);
  render(
    <MemoryRouter>
      <Briefing scope={{ projectId: 'work' }} update={0} destination={() => '/activity'} />
    </MemoryRouter>,
  );
}
describe('Briefing controls', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });
  it('sends the displayed checkpoint only after explicit review and never during partial coverage', async () => {
    open({ ...state, total: 1, partial: ['insight'] });
    const mark = await screen.findByText('Mark reviewed');
    fireEvent.click(mark);
    expect(api.updateContinuity).not.toHaveBeenCalled();
    cleanup();
    api.updateContinuity.mockResolvedValue({ ...state, revision: 5, since: state.asOf });
    open({ ...state, total: 1 });
    fireEvent.click(await screen.findByText('Mark reviewed'));
    await screen.findByText('Changes saved.');
    expect(api.updateContinuity).toHaveBeenCalledWith({
      action: 'seen',
      projectId: 'work',
      revision: 4,
      asOf: state.asOf,
    });
  });
  it('retries unavailable destinations when Activity is refreshed', async () => {
    api.sources.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
      sources: [{ id: 'project:work', label: 'Work', kind: 'project' }],
    });
    api.continuity.mockResolvedValue(state);
    const view = (update: number) => (
      <MemoryRouter>
        <Briefing scope={{}} update={update} destination={() => '/activity'} />
      </MemoryRouter>
    );
    const { rerender } = render(view(0));
    await screen.findByText(/Couldn’t load the destination list/);
    rerender(view(1));
    await screen.findByRole('option', { name: 'Work' });
    expect(screen.queryByText(/Couldn’t load the destination list/)).toBeNull();
  });

  it('helps restore incomplete sources without claiming the owner is caught up', async () => {
    open({ ...state, partial: ['insight'] });
    await screen.findByText(/Missing updates from Insights/);
    expect(screen.queryByText(/No new activity/)).toBeNull();
    const warning = within(screen.getByRole('alert'));
    const link = warning.getByRole('link', { name: 'Insights settings' });
    expect(link.getAttribute('href')).toBe('/insights?view=settings');
  });

  it('keeps empty briefings from moving the shared checkpoint', async () => {
    open();
    expect(((await screen.findByText('Mark reviewed')) as HTMLButtonElement).disabled).toBe(true);
  });

  it('explains an unavailable briefing and keeps a route to the original feed', async () => {
    api.continuity.mockRejectedValueOnce({ status: 404 });
    open();
    await screen.findByText(/This briefing is unavailable/);
    expect(screen.getByRole('link', { name: 'View current activity' }).getAttribute('href')).toBe(
      '/activity',
    );
  });

  it('disables duplicate milestones before sending and separates management from progress', async () => {
    open({
      ...state,
      goals: [
        {
          id: 'test',
          title: 'Plan release',
          milestones: ['Test'],
          completed: 0,
          assignmentIds: [],
          status: 'active',
        },
      ],
    });
    const steps = await screen.findByLabelText(/Milestones/);
    fireEvent.change(screen.getByLabelText(/accomplish/), { target: { value: 'Launch' } });
    fireEvent.change(steps, { target: { value: 'Test\n Test ' } });
    expect((screen.getByText('Preview plan') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Manage objective').closest('details')?.open).toBe(false);
    fireEvent.click(screen.getByText('Complete milestone'));
    expect(screen.getByText(/Confirm this milestone/)).toBeTruthy();
    expect(api.updateContinuity).not.toHaveBeenCalled();
  });

  it('keeps an editable outline after conflict without automatically retrying or authorizing', async () => {
    const plan = {
      id: 'preview',
      title: 'Plan',
      permission: 'track',
      steps: ['Confirm timing'],
      preserved: [],
      removed: [],
      explanation: [],
    };
    open({ ...state, plan });
    const steps = await screen.findByLabelText('Steps');
    fireEvent.change(steps, { target: { value: 'Confirm date' } });
    api.updateContinuity.mockRejectedValueOnce({ status: 409 });
    fireEvent.click(screen.getByText('Continue to approval'));
    await screen.findByText(/review the latest version/i);
    await waitFor(() => expect(api.continuity).toHaveBeenCalledTimes(2));
    expect(api.updateContinuity).toHaveBeenCalledTimes(1);
    expect(screen.getByDisplayValue('Confirm date')).toBeTruthy();
  });
});
