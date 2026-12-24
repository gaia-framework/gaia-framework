import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, type TeamBoard } from '@gaia-framework/browser-sdk';
import { TeamPanel } from './TeamPanel';

const { teams, mediaService } = vi.hoisted(() => ({ mediaService: { listMedia: vi.fn() }, teams: { pending: vi.fn(), submit: vi.fn(), history: vi.fn() } }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ subagentsService: { teams }, mediaService }) }));

const board: TeamBoard = {
  rootRunId: 'root', objective: 'Verify export', revision: 4, status: 'active', sequence: 1,
  roles: [{ name: 'Investigator', key: 'qa', bindingRevision: 2, subagentId: 'worker' }],
  tasks: [
    { key: 'A', revision: 3, state: 'review', role: 'qa', instructions: 'Find sample', acceptance: 'Reproducible', dependsOn: [],
      attempts: [{ attempt: 1, childRunId: 'child', subagentId: 'worker', result: 'Sample found', status: 'completed', inputs: [] }] },
    { key: 'B', revision: 1, state: 'waiting', role: 'qa', instructions: 'Test fix', acceptance: 'Test passes', dependsOn: ['A'], attempts: [] },
  ],
  notes: [{ id: 'note', from: 'A', to: 'B', text: 'Check two columns', createdAt: '2026-09-18T09:00:00Z' }],
  limits: { maxTasks: 32, maxDependencies: 96, maxNotes: 32, maxAttempts: 3, messaging: true },
};

function panel(inspect = vi.fn()) {
  return <TeamPanel group={{ run: { id: 'root', conversationId: 'chat', status: 'running' },
    title: 'Export', workers: [], team: board }} workers={[]} agents={<p>Worker list</p>} paused={false} onInspect={inspect} />;
}

describe('Team inspector', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    teams.history.mockResolvedValue({ board, events: [{ kind: 'assigned', actor: 'lead', sequence: 1, taskKey: 'A', createdAt: '2026-09-18T08:30:00Z' }] });
  });

  it('shows waiting tasks without workers and links to the exact attempt and peer notes', async () => {
    const inspect = vi.fn();
    render(panel(inspect));
    expect(await screen.findByLabelText('Outstanding dependencies')).toHaveTextContent('Waiting for A (Needs review)');
    fireEvent.click(screen.getByRole('button', { name: /Open assignment/ }));
    expect(inspect).toHaveBeenCalledWith('worker', 'child');
    fireEvent.click(screen.getByRole('button', { name: 'Agents' }));
    expect(screen.getByRole('region', { name: 'Investigator' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /A · Attempt 1/ }));
    expect(inspect).toHaveBeenLastCalledWith('worker', 'child');
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    expect(screen.getByText('Check two columns')).toBeVisible();
    expect(screen.getByText('Retrieval unknown')).toBeVisible();
    expect(screen.getByText('Open attempt 1')).toBeVisible();
  });

  it('opens the pending result directly from Activity without recording a decision or losing other drafts', async () => {
    render(panel());
    fireEvent.click(await screen.findByText('Add task'));
    fireEvent.change(screen.getByLabelText('Role name'), { target: { value: 'New role' } });
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    const target = screen.getByText('Review result');
    const review = target.closest('details')!;
    review.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByRole('button', { name: 'Open result · A' }));
    await waitFor(() => expect(target).toHaveFocus());
    expect(review).toHaveAttribute('open');
    expect(review.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
    expect(screen.getByText('Sample found', { selector: 'details[open] > p' })).toBeVisible();
    expect(screen.getByLabelText('Role name')).toHaveValue('New role');
    expect(teams.submit).not.toHaveBeenCalled();
  });

  it('binds acceptance to the reviewed attempt and refreshes on conflict without repeating the decision', async () => {
    teams.submit.mockRejectedValueOnce(new ApiClientError('Changed.', { status: 409, code: 'team_revision_conflict' }));
    render(panel());
    fireEvent.click(await screen.findByText('Review result'));
    fireEvent.change(screen.getByLabelText('Decision for A'), { target: { value: 'accept' } });
    expect(screen.getByText('Record decision')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Reason for decision'), { target: { value: 'Reproduced' } });
    fireEvent.change(screen.getByLabelText(/Finding 1/), { target: { value: 'Empty input' } });
    fireEvent.click(screen.getByText('Record decision'));
    expect(await screen.findByText(/Review the refreshed plan/)).toBeVisible();
    expect(teams.submit).toHaveBeenCalledExactlyOnceWith('root', {
      kind: 'decide', task: 'A', body: { expectedTaskRevision: 3, attempt: 1, childRunId: 'child', decision: 'accept',
        reason: 'Reproduced', findings: [{ key: 'finding1', text: 'Empty input' }] },
    });
    await waitFor(() => expect(teams.history.mock.calls.length).toBeGreaterThan(1));
  });

  it('only sends selected findings from accepted revisions when assigning and pauses offline', async () => {
    teams.history.mockResolvedValue({ board: { ...board, tasks: [
      { ...board.tasks[0], state: 'accepted', findings: [{ key: 'sample', text: 'Header only' }] },
      { ...board.tasks[1], state: 'ready' },
    ] }, events: [] });
    render(panel());
    fireEvent.click(await screen.findByText('Assign task'));
    fireEvent.click(screen.getByLabelText(/Header only/));
    const action = screen.getByText('Assign to Investigator');
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(action).toBeDisabled();
    act(() => { window.dispatchEvent(new Event('online')); });
    fireEvent.click(action);
    await waitFor(() => expect(teams.submit).toHaveBeenCalledWith('root', {
      kind: 'assign', task: 'B', body: { expectedTaskRevision: 1, expectedBindingRevision: 2,
        inputs: [{ taskKey: 'A', revision: 3, findingKey: 'sample' }] },
    }));
  });

  it('keeps a follow-up tied to the retained specialist when adding a role to this plan', async () => {
    const view = panel();
    render(<TeamPanel {...view.props} followUpFor="reviewer" workers={[{
      id: 'reviewer', name: 'QA', assistantId: 'specialist', parentRunId: 'original-parent', rootRunId: 'original-parent',
      conversationId: 'private-qa', state: 'open', revision: 2, createdAt: '2026-12-01', updatedAt: '2026-12-01',
    }]} />);
    fireEvent.change(await screen.findByLabelText('Instructions'), { target: { value: 'Check mobile' } });
    fireEvent.change(screen.getByLabelText(/What would count/), { target: { value: 'Attach test log' } });
    fireEvent.click(screen.getByText('Add to plan'));
    await waitFor(() => expect(teams.submit).toHaveBeenCalledWith('root', {
      kind: 'edit', body: { expectedRevision: 4, roles: [{ key: 'manual1', name: 'QA', subagentId: 'reviewer', assistantId: 'specialist' }],
        tasks: [{ key: 'T1', role: 'manual1', instructions: 'Check mobile', acceptance: 'Attach test log', dependsOn: [] }] },
    }));
  });

  it('edits a waiting task with explicit message opt-in and the original plan revision', async () => {
    render(panel());
    fireEvent.click(await screen.findByText('Edit task'));
    fireEvent.click(screen.getByLabelText('Allow peer messages'));
    fireEvent.click(screen.getByText('Save task'));
    await waitFor(() => expect(teams.submit).toHaveBeenCalledWith('root', {
      kind: 'edit', body: { expectedRevision: 4, tasks: [{
        key: 'B', role: 'qa', instructions: 'Test fix', acceptance: 'Test passes', dependsOn: ['A'], allowMessages: true,
      }] },
    }));
  });

  it('defaults to a fresh worker, retains a draft between tabs and enforces the total dependency cap', async () => {
    teams.history.mockResolvedValue({ board: { ...board, limits: { ...board.limits, maxDependencies: 2 } }, events: [] });
    render(panel());
    fireEvent.click(await screen.findByText('Add task'));
    expect(screen.getByLabelText('Assign to')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Role name'), { target: { value: 'Reviewer' } });
    fireEvent.click(screen.getByLabelText(/A · Find sample/));
    expect(screen.getByLabelText(/B · Test fix/)).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Plan' }));
    expect(screen.getByLabelText('Role name')).toHaveValue('Reviewer');
    expect(screen.getByLabelText(/A · Find sample/)).toBeChecked();
  });

  it('prevents indirect cycles before submission', async () => {
    const tasks = [...board.tasks,
      { ...board.tasks[1], key: 'C', instructions: 'Regression', dependsOn: ['B'] },
      { ...board.tasks[1], key: 'D', instructions: 'Release', dependsOn: ['C'] }];
    teams.history.mockResolvedValue({ board: { ...board, tasks }, events: [] });
    render(panel());
    fireEvent.click((await screen.findAllByText('Edit task'))[0]);
    expect(screen.getByLabelText(/D · Release/)).toBeDisabled();
    expect(screen.getByLabelText(/C · Regression/)).toBeDisabled();
    expect(screen.getByLabelText(/A · Find sample/)).toBeEnabled();
  });

  it('keeps approvals visible from Activity and targets only the matching current run', async () => {
    const inspect = vi.fn();
    const view = panel(inspect);
    teams.history.mockResolvedValue({ board: { ...board, tasks: [{ ...board.tasks[0], state: 'assigned' }] }, events: [] });
    const worker = {
      id: 'worker', currentRunId: 'child', currentRunStatusDetail: 'waiting_for_approval' as const, parentRunId: 'root',
      rootRunId: 'root', conversationId: 'private', state: 'open' as const, revision: 1, createdAt: '', updatedAt: '',
    };
    const result = render(<TeamPanel {...view.props} workers={[worker]} />);
    await screen.findByText(/Approval needed/);
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review request' }));
    expect(inspect).toHaveBeenCalledWith('worker', 'child');
    result.rerender(<TeamPanel {...view.props} workers={[{ ...worker, currentRunId: 'unrelated' }]} />);
    expect(screen.queryByText(/Approval needed/)).toBeNull();
  });

  it.each([
    ['sealed', 'running', 'Pending retrieval'],
    ['active', 'completed', 'Not retrieved'],
    ['partial', 'running', 'Not retrieved'],
  ])('reports peer retrieval on a %s board with a %s recipient', async (status, workerStatus, label) => {
    const attempt = { ...board.tasks[0].attempts[0], status: workerStatus };
    const snapshot = {
      ...board,
      status,
      tasks: [{ ...board.tasks[0], attempts: [attempt] }, board.tasks[1]],
      notes: [{ ...board.notes[0], to: 'A', from: 'B', recipientRunId: 'child' }],
    };
    teams.history.mockResolvedValue({ board: snapshot, events: [] });

    render(panel());
    fireEvent.click(await screen.findByText(/1 peer message/));
    expect(await screen.findByText(label)).toBeVisible();
  });

  it('opens the exact retry and sender even if earlier board events were truncated', async () => {
    const inspect = vi.fn();
    const a = board.tasks[0];
    const retry = { ...a.attempts[0], attempt: 2, childRunId: 'second', subagentId: 'reviewer' };
    teams.history.mockResolvedValue({ board: { ...board, tasks: [{ ...a, attempts: [...a.attempts, retry] }, board.tasks[1]],
      notes: [{ ...board.notes[0], senderRunId: 'child', deliveredAt: board.notes[0].createdAt }] },
      truncated: true, events: [{ kind: 'review', taskKey: 'A', childRunId: 'second', attempt: 2, sequence: 12 }] });
    render(panel(inspect));
    await screen.findByText(/1 peer message/);
    fireEvent.click(screen.getByRole('button', { name: 'Agents' }));
    fireEvent.click(screen.getByRole('button', { name: /A · Attempt 2/ }));
    expect(inspect).toHaveBeenLastCalledWith('reviewer', 'second');
    fireEvent.click(screen.getByText(/1 peer message/));
    fireEvent.click(screen.getByText('Open attempt 2'));
    expect(inspect).toHaveBeenLastCalledWith('reviewer', 'second');
    expect(screen.getByText('Retrieved')).toBeVisible();
    fireEvent.click(screen.getByText('Open sender'));
    expect(inspect).toHaveBeenLastCalledWith('worker', 'child');
  });

  it('matches peer replies to both original assignments and opens the published media revision', async () => {
    const first = { ...board.notes[0], senderRunId: 'child', recipientRunId: 'original', deliveredAt: board.notes[0].createdAt };
    const reply = { ...first, id: 'reply', from: 'B', to: 'A', text: 'Verified', replyTo: 'note',
      senderRunId: 'successor', recipientRunId: 'child', acknowledgedAt: first.createdAt };
    teams.history.mockResolvedValue({ board: { ...board, strategy: 'hybrid', notes: [first, reply],
      knowledge: [{ rootRunId: 'source', taskKey: 'seats', key: 'summary', text: 'Confirmed capacity',
        artifacts: [{ key: 'layout', title: 'Seating plan', text: 'Four spare seats', version: 2 }] }],
      artifacts: [{ taskKey: 'A', key: 'spreadsheet', title: 'Calculations', version: 1,
        childRunId: 'child', text: 'Report', mediaIds: ['saved-media'], createdAt: first.createdAt }] }, events: [] });
    render(panel());
    fireEvent.click(await screen.findByText(/2 peer messages/));
    expect(screen.getByText('Acknowledged')).toBeVisible();
    expect(screen.queryByText('Reply to A')).toBeNull();
    const search = screen.getByRole('searchbox', { name: 'Search peer messages' });
    fireEvent.change(search, { target: { value: 'verified' } });
    expect(screen.getByText(/Showing 1 of 2 messages/)).toBeVisible();
    fireEvent.change(search, { target: { value: 'missing phrase' } });
    expect(screen.getByText('No matching messages.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Workspace' }));
    expect(screen.getByRole('link', { name: /Open attachment 1/ })).toHaveAttribute('href', '/library?media=saved-media');
    expect(screen.getByText('Calculations')).toBeVisible();
    fireEvent.click(screen.getByText(/seats · summary/));
    expect(screen.getByText('Confirmed capacity')).toBeVisible();
    fireEvent.click(screen.getByText(/Seating plan · v2/));
    expect(screen.getByText('Four spare seats')).toBeVisible();
  });

  it('attaches only selected ready file IDs and validates distinct finding keys', async () => {
    mediaService.listMedia.mockResolvedValue({ items: [
      { id: 'report', status: 'ready', type: 'document', fileName: 'report.pdf', signedUrl: 'temporary' },
      { id: 'gone', status: 'deletion_pending', type: 'file', fileName: 'gone.pdf' },
    ] });
    render(panel());
    fireEvent.click(await screen.findByText('Review result'));
    fireEvent.change(screen.getByLabelText('Decision for A'), { target: { value: 'accept' } });
    fireEvent.change(screen.getByLabelText('Reason for decision'), { target: { value: 'Checked' } });
    fireEvent.change(screen.getByLabelText(/Finding 1/), { target: { value: 'Evidence' } });
    fireEvent.change(screen.getByLabelText('Finding key'), { target: { value: 'report' } });
    fireEvent.click(screen.getByText(/Attach evidence/));
    fireEvent.click(await screen.findByText(/report.pdf/));
    expect(screen.queryByText(/gone.pdf/)).toBeNull();
    fireEvent.click(screen.getByText('Add finding'));
    fireEvent.change(screen.getByLabelText(/Finding 2/), { target: { value: 'Valid' } });
    fireEvent.change(screen.getAllByLabelText('Finding key')[1], { target: { value: 'report' } });
    expect(screen.getByText('Record decision')).toBeDisabled();
    fireEvent.change(screen.getAllByLabelText('Finding key')[1], { target: { value: 'check' } });
    fireEvent.click(screen.getByText('Record decision'));
    expect(teams.submit).toHaveBeenCalledWith('root', expect.objectContaining({ body: expect.objectContaining({
      findings: [{ key: 'report', text: 'Evidence', mediaIds: ['report'] }, { key: 'check', text: 'Valid' }],
    }) }));
  });
});
