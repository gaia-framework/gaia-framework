import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Briefing from './Briefing';

const api = vi.hoisted(() => ({ continuity: vi.fn(), updateContinuity: vi.fn(), projects: vi.fn() }));
vi.mock('../../../hooks/useAssistant', () => ({ useAssistant: () => ({ assistants: [] }) }));
vi.mock('../../../contexts/ProjectsContext', () => ({ useProjects: api.projects }));
vi.mock('../../../hooks/useServices', () => ({
  useServices: () => ({ activityService: api }),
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

function open(value: object = state, onDirtyChange?: (dirty: boolean) => void) {
  api.projects.mockReturnValue({ projects: [] });
  api.continuity.mockResolvedValue(value);
  render(
    <MemoryRouter>
      <Briefing
        scope={{ projectId: 'work' }}
        update={0}
        destination={() => '/activity'}
        onDirtyChange={onDirtyChange}
      />
    </MemoryRouter>,
  );
}
describe('Briefing controls', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });
  const planning = { limit: 3, maxReplans: 2, suggestPlans: true, autoReplan: false, suggestRoutines: true };
  it('keeps large input lists folded and links back to the actual run with its version', async () => {
    const parameters = Array.from({ length: 25 }, (_, i) => ({
      key: 'p' + i,
      label: 'Target ' + i,
      value: 'example-' + i,
    }));
    const routine = {
      id: 'r',
      title: 'Check package',
      uses: 1,
      steps: ['Select package'],
      version: 2,
      parameters,
      history: [
        {
          version: 1,
          title: 'Original',
          enabled: false,
          parameters: [{ key: 'p0', label: 'Original target', value: 'demo@1.0.0' }],
        },
      ],
      executions: [
        {
          assignmentId: 'result',
          version: 1,
          title: 'Checked package',
          status: 'completed',
          updatedAt: state.asOf,
        },
      ],
    };
    open({ ...state, planning, routines: [routine] });
    fireEvent.click(await screen.findByText('Check package · 1 proposal'));
    const inputs = screen.getByText('Inputs · 25 ready');
    expect(inputs.closest('details')?.open).toBe(false);
    fireEvent.click(inputs);
    fireEvent.change(screen.getByLabelText('Target 24'), { target: { value: '' } });
    const missing = screen.getByText('Inputs · 1 missing');
    fireEvent.click(missing);
    fireEvent.click(screen.getByText('Go to first missing input'));
    expect(missing.closest('details')?.open).toBe(true);
    expect(document.activeElement).toBe(screen.getByLabelText('Target 24'));
    const invalid = screen.getByLabelText('Target 18');
    fireEvent.change(invalid, { target: { value: 'x'.repeat(161) } });
    fireEvent.click(screen.getByText('Inputs · Shorten input'));
    fireEvent.click(screen.getByText('Go to first invalid input'));
    expect(invalid.closest('details')?.open).toBe(true);
    expect(document.activeElement).toBe(invalid);
    fireEvent.change(invalid, { target: { value: 'demo@1.0.0' } });
    expect(screen.getByText('Go to first missing input')).toBeTruthy();
    fireEvent.click(screen.getByText('Recent assignments (1)'));
    expect(screen.getByText('Checked package').closest('a')?.getAttribute('href')).toBe('/activity/result');
    fireEvent.click(screen.getByText('Version 1 · Original'));
    expect(screen.getByText('Previews disabled')).toBeTruthy();
    expect(screen.getByText('demo@1.0.0')).toBeTruthy();
    expect(api.updateContinuity).not.toHaveBeenCalled();
  });

  it('converts a local routine time to an exact instant and blocks incomplete offsets', async () => {
    const routine = {
      id: 'r',
      title: 'Solar timer',
      uses: 0,
      steps: ['Wait'],
      version: 1,
      parameters: [{ key: 'p1', label: 'Date and time (ISO with offset)', kind: 'date' }],
    };
    open({ ...state, planning, routines: [routine] });
    fireEvent.click(await screen.findByText('Solar timer · 0 proposals'));
    fireEvent.click(screen.getByText('Go to first missing input'));
    const field = document.activeElement as HTMLInputElement;
    expect(field.type).toBe('datetime-local');
    fireEvent.change(field, { target: { value: '2027-04-21T10:00' } });
    fireEvent.click(screen.getByText('Enter exact timestamp'));
    const input = screen.getByLabelText('Date and time (ISO with offset)') as HTMLInputElement;
    expect(input.value).toBe(new Date(2027, 3, 21, 10).toISOString());
    fireEvent.change(input, { target: { value: '2027-04-21T10:00' } });
    expect((screen.getByText('Preview routine') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: '2027-04-21T10:00Z' } });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(input, { target: { value: '2027-02-30T10:00:00Z' } });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Inputs · Check date and time')).toBeTruthy();
    expect(screen.getByText(/This date does not exist/)).toBeTruthy();
    fireEvent.change(input, { target: { value: '2028-02-29T23:59:00-05:00' } });
    expect(input.getAttribute('aria-invalid')).toBe('false');
    expect((screen.getByText('Preview routine') as HTMLButtonElement).disabled).toBe(false);
    expect(api.updateContinuity).not.toHaveBeenCalled();
  });

  it('keeps long routine inputs visible without previewing or saving a truncated target', async () => {
    const routine = {
      id: 'r',
      title: 'Check package',
      uses: 0,
      steps: ['Review'],
      version: 1,
      parameters: [{ key: 'p1', label: 'Target', value: 'demo@1.0.0', kind: 'package' }],
    };
    open({ ...state, planning, routines: [routine] });
    fireEvent.click(await screen.findByText('Check package · 0 proposals'));
    fireEvent.click(screen.getByText('Manage versions'));
    const input = screen.getByLabelText('Target') as HTMLInputElement;
    expect(input.hasAttribute('maxlength')).toBe(false);
    const pasted = 'a'.repeat(155) + '@1.0.0';
    fireEvent.change(input, { target: { value: pasted } });
    expect(input.value).toBe(pasted);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    for (const label of ['Preview routine', 'Save new version']) {
      const button = screen.getByText(label) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
    }
    expect(api.updateContinuity).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: pasted.slice(1) } });
    expect((screen.getByText('Preview routine') as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps alert changes local across refresh and rejects a stale save', async () => {
    const dirty = vi.fn();
    api.projects.mockReturnValue({ projects: [] });
    api.continuity.mockResolvedValue(state);
    const view = (update: number) => (
      <MemoryRouter>
        <Briefing scope={{}} update={update} destination={() => '/activity'} onDirtyChange={dirty} />
      </MemoryRouter>
    );
    const { rerender } = render(view(0));
    fireEvent.click(await screen.findByText('Alerts and learning'));
    const select = screen.getByLabelText(/Assignment alerts/) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'all' } });
    expect(dirty).toHaveBeenLastCalledWith(true);
    api.continuity.mockResolvedValue({ ...state, revision: 5, alerts: 'important' });
    rerender(view(1));
    await screen.findByText(/Alerts or learning changed/);
    expect(select.value).toBe('all');
    expect((screen.getByText('Save preferences') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText('Reload alert settings'));
    expect(select.value).toBe('important');
    expect(dirty).toHaveBeenLastCalledWith(false);
    const learning = screen.getByLabelText(/Learn from future assignments/) as HTMLInputElement;
    fireEvent.click(learning);
    fireEvent.click(screen.getByText('Discard alert changes'));
    expect(learning.checked).toBe(false);
    expect(api.updateContinuity).not.toHaveBeenCalled();
  });

  it('keeps the alert draft on a conflicting save and clears the warning on discard', async () => {
    api.updateContinuity.mockRejectedValueOnce({ status: 409 });
    open();
    fireEvent.click(await screen.findByText('Alerts and learning'));
    const select = screen.getByLabelText(/Assignment alerts/) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'all' } });
    fireEvent.click(screen.getByText('Save preferences'));
    const warning = await screen.findByText(/Activity changed before your preferences/);
    expect(select.value).toBe('all');
    fireEvent.click(screen.getByText('Discard alert changes'));
    expect(select.value).toBe('inbox');
    expect(warning.isConnected).toBe(false);
    expect(api.updateContinuity).toHaveBeenCalledTimes(1);
  });

  it('explains which milestone to shorten and guards an implicit submit', async () => {
    open();
    const steps = await screen.findByLabelText(/Milestones/);
    fireEvent.change(screen.getByLabelText(/accomplish/), { target: { value: 'Launch' } });
    fireEvent.change(steps, { target: { value: 'Check\n' + 'x'.repeat(301) } });
    expect(screen.getByRole('alert').textContent).toMatch(/milestone 2/);
    fireEvent.submit(steps.closest('form')!);
    expect(api.updateContinuity).not.toHaveBeenCalled();
  });

  it('clears the navigation warning when changes to preferences or routine inputs are undone', async () => {
    const changed = vi.fn();
    const routine = { id: 'r', title: 'Check package', uses: 0, steps: ['Select package'], version: 2 };
    open({ ...state, planning, routines: [routine] }, changed);
    fireEvent.click(await screen.findByText('Planning preferences'));
    fireEvent.click(screen.getByLabelText('Suggest a new plan when work stalls'));
    expect(changed).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByText('Discard preference changes'));
    expect(changed).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByText(/Check package/));
    fireEvent.change(screen.getByLabelText('Routine name'), { target: { value: 'New name' } });
    expect(changed).toHaveBeenLastCalledWith(true);
    expect((screen.getByText('Delete routine') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Routine name'), { target: { value: 'Check package' } });
    expect((screen.getByText('Delete routine') as HTMLButtonElement).disabled).toBe(false);
    expect(changed).toHaveBeenLastCalledWith(false);
    expect(api.updateContinuity).not.toHaveBeenCalled();
  });
  it('preserves a local edit across a remote preference change and requires reloading', async () => {
    const props = { scope: { projectId: 'work' }, destination: () => '/activity' };
    api.projects.mockReturnValue({ projects: [] });
    api.continuity.mockResolvedValue({ ...state, planning });
    const view = (update: number) => (
      <MemoryRouter>
        <Briefing {...props} update={update} />
      </MemoryRouter>
    );
    const { rerender } = render(view(0));
    fireEvent.click(await screen.findByText('Planning preferences'));
    fireEvent.click(screen.getByLabelText('Suggest a new plan when work stalls'));
    api.continuity.mockResolvedValue({ ...state, revision: 5, planning: { ...planning, limit: 2 } });
    rerender(view(1));
    const reload = await screen.findByText('Reload preferences');
    expect((screen.getByText('Save planning preferences') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByLabelText(/Suggestions per problem/)).toBeTruthy();
    fireEvent.click(reload);
    expect(screen.queryByText('Reload preferences')).toBeNull();
    expect(screen.queryByLabelText(/Suggestions per problem/)).toBeNull();
    expect(api.updateContinuity).not.toHaveBeenCalled();
  });
  it('sends only the scoped planning preferences and the selected cap', async () => {
    api.updateContinuity.mockResolvedValue({
      ...state,
      revision: 5,
      planning: { ...planning, autoReplan: true },
    });
    open({ ...state, planning });
    fireEvent.click(await screen.findByText('Planning preferences'));
    fireEvent.click(screen.getByLabelText('Suggest a new plan when work stalls'));
    fireEvent.change(screen.getByLabelText(/Suggestions per problem/), { target: { value: '1' } });
    fireEvent.click(screen.getByText('Save planning preferences'));
    await screen.findByText('Changes saved.');
    expect(api.updateContinuity).toHaveBeenCalledWith({
      action: 'planning',
      projectId: 'work',
      revision: 4,
      suggestPlans: true,
      autoReplan: true,
      suggestRoutines: true,
      maxReplans: 1,
    });
  });
  it('previews one-time inputs separately from versioned defaults', async () => {
    const routine = {
      id: 'r',
      title: 'Check releases',
      version: 2,
      uses: 0,
      steps: ['Select repository'],
      parameters: [{ key: 'p1', kind: 'repository', label: 'Target', value: 'org/one' }],
    };
    const updated = { ...state, planning, routines: [routine] };
    api.updateContinuity.mockResolvedValue({ ...updated, revision: 5 });
    open(updated);
    fireEvent.click(await screen.findByText(/Check releases/));
    fireEvent.change(screen.getByLabelText('Target'), { target: { value: 'org/two' } });
    fireEvent.click(screen.getByText('Preview routine'));
    await screen.findByText('Plan ready for review.');
    expect(api.updateContinuity).toHaveBeenCalledWith({
      action: 'plan',
      projectId: 'work',
      revision: 4,
      routineId: 'r',
      inputs: { p1: 'org/two' },
    });
    fireEvent.click(screen.getByText('Discard edits'));
    expect((screen.getByLabelText('Target') as HTMLInputElement).value).toBe('org/one');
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
  it('allows retry when the owner project list is unavailable', async () => {
    const refresh = vi.fn();
    api.projects.mockReturnValue({ projects: [], error: 'Offline', refresh });
    api.continuity.mockResolvedValue(state);
    const view = (update: number) => (
      <MemoryRouter>
        <Briefing scope={{}} update={update} destination={() => '/activity'} />
      </MemoryRouter>
    );
    const { rerender } = render(view(0));
    fireEvent.click(await screen.findByText('Retry loading projects'));
    expect(refresh).toHaveBeenCalledOnce();
    api.projects.mockReturnValue({ projects: [{ id: 'work', name: 'Work' }] });
    rerender(view(1));
    await screen.findByRole('option', { name: 'Work' });
    expect(screen.queryByText('Retry loading projects')).toBeNull();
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
