import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SubagentsPanel, SubagentWorkerList, SubagentInspector } from './SubagentsPanel';
import { SubagentCurrentWorkChangedError } from '../../../services/SubagentsService';
import type { ChatMessage } from '../../../types';

const { services, worker, recovery } = vi.hoisted(() => {
  const worker = { id: 'worker-1', parentRunId: 'parent-run', rootRunId: 'parent-run', conversationId: 'child-conversation', state: 'open', revision: 1 };
  const recovery = { runId: 'child-run', conversationId: 'child-conversation', status: 'running', latestSequence: 7, partialMessage: null };
  return {
    worker, recovery,
    services: {
      subagentsService: { listSubagents: vi.fn(), getSubagent: vi.fn(), listRuns: vi.fn(), recoverRun: vi.fn(), watchRun: vi.fn(), followUp: vi.fn(), recoverPendingFollowUp: vi.fn(), getPendingFollowUp: vi.fn(), getApprovalReceipt: vi.fn(), stopCurrentWork: vi.fn(), close: vi.fn(), decideApproval: vi.fn() },
      messageService: { getMessagesByConversationId: vi.fn() },
    },
  };
});

vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => services }));
vi.mock('../../../hooks/useConversationImageRecovery', () => ({ useConversationImageRecovery: () => vi.fn() }));
vi.mock('../Messages/Message', () => ({ default: ({ message }: { message: ChatMessage }) => <p>{message.content.flatMap(item => 'text' in item ? item.text : []).join(' ')}</p> }));
vi.mock('../Messages/MessageList', () => ({ default: ({ conversationId, messages, beforeMessage, messageHeader }: {
  conversationId: string; messages: ChatMessage[]; beforeMessage?: (message: ChatMessage, index: number) => React.ReactNode;
  messageHeader?: (message: ChatMessage, index: number) => React.ReactNode;
}) => <><p>Transcript: {conversationId}</p>{messages.map((message, index) => <div key={message.id ?? index}>
  {beforeMessage?.(message, index)}{messageHeader?.(message, index)}<p>{message.content.flatMap(item => 'text' in item ? item.text : []).join(' ')}</p>
</div>)}</> }));
vi.mock('../Tools/ToolApprovalMessage', () => ({ default: ({ onApprovalDecision }: { onApprovalDecision: (decision: string) => void }) => <><button onClick={() => onApprovalDecision('approve')}>Approve child action</button><button onClick={() => onApprovalDecision('reject')}>Reject child action</button></> }));

describe('SubagentsPanel', () => {
  afterEach(() => { vi.useRealTimers(); });
  beforeEach(() => {
    vi.clearAllMocks();
    services.subagentsService.getPendingFollowUp.mockReturnValue(undefined);
    services.subagentsService.getApprovalReceipt.mockReturnValue(undefined);
    services.subagentsService.decideApproval.mockImplementation(async (runId, requestId, decision, toolIdentities) => ({ runId, requestId, decision, toolIdentities }));
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
      matches: false, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    services.subagentsService.listSubagents.mockResolvedValue([worker]);
    services.subagentsService.getSubagent.mockResolvedValue(worker);
    services.subagentsService.listRuns.mockResolvedValue([{ id: 'child-run', status: 'completed' }]);
    services.subagentsService.recoverRun.mockResolvedValue(recovery);
    services.subagentsService.close.mockResolvedValue({ ...worker, state: 'closed' });
    services.subagentsService.watchRun.mockImplementation(() => new Promise(() => {}));
    services.messageService.getMessagesByConversationId.mockResolvedValue([]);
  });

  it('keeps the unsent draft and stops inspector reads and actions while sign-in is required', async () => {
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker, currentRunId: 'child-run', currentRunStatus: 'running' });
    services.subagentsService.watchRun.mockImplementation(() => new Promise(() => {}));
    const view = render(<SubagentInspector id={worker.id} activeParentRunId="parent-run" onHide={() => {}} />);
    const input = await screen.findByLabelText('Follow up');
    await userEvent.type(input, 'Keep this unsent follow-up');
    const streamSignal = services.subagentsService.watchRun.mock.calls[0][3] as AbortSignal;
    view.rerender(<SubagentInspector id={worker.id} activeParentRunId="parent-run" authenticationRequired onHide={() => {}} />);
    expect(streamSignal.aborted).toBe(true);
    expect(input).toHaveValue('Keep this unsent follow-up');
    expect(input).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send follow-up' })).toBeDisabled();
    const reads = services.subagentsService.getSubagent.mock.calls.length;
    vi.useFakeTimers();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(120000);
    });
    expect(services.subagentsService.getSubagent).toHaveBeenCalledTimes(reads);
    expect(services.subagentsService.followUp).not.toHaveBeenCalled();
    vi.useRealTimers();
    view.rerender(<SubagentInspector id={worker.id} activeParentRunId="parent-run" onHide={() => {}} />);
    expect(input).toHaveValue('Keep this unsent follow-up');
    expect(input).not.toBeDisabled();
  });

  it('explains budget-paused work in the overview and inspector without offering an automatic resume', async () => {
    const paused = { ...worker, name: 'Reviewer', latestUpdate: 'Saved progress', currentRunId: 'child-run',
      currentRunStatus: 'running', currentRunStatusDetail: 'waiting_for_budget' };
    services.subagentsService.listSubagents.mockResolvedValue([paused]);
    services.subagentsService.getSubagent.mockResolvedValue({ ...paused, currentRunStatusDetail: undefined });
    services.subagentsService.recoverRun.mockResolvedValue({ ...recovery, statusDetail: 'waiting_for_budget' });
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    const card = await screen.findByRole('button', { name: 'Reviewer: Paused for budget' });
    expect(card).toHaveTextContent('Saved progress');
    expect(card).toHaveTextContent('Review and extend the budget, then resume this Run.');
    await userEvent.click(card);
    expect(await screen.findByRole('heading', { name: 'Reviewer' })).toBeInTheDocument();
    expect(screen.getByText('Paused for budget')).toBeInTheDocument();
    expect(screen.getByText('Saved work is retained. Review and extend the budget, then resume this Run.')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('Working')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /resume|extend/i })).not.toBeInTheDocument();
  });

  it('separates the retained name, current task and latest activity in an accessible worker card', async () => {
    const selected = vi.fn();
    render(<SubagentWorkerList workers={[{ ...worker, name: 'Authentication reviewer',
      task: 'Check the refreshed credentials.', latestUpdate: 'The endpoint is reachable.',
      createdAt: '2026-10-23T00:00:00Z', updatedAt: '2026-10-23T00:00:00Z',
      state: 'open' }]} onSelect={selected} />);
    const card = screen.getByRole('button', { name: 'Authentication reviewer: Ready' });
    expect(card).toHaveTextContent('Check the refreshed credentials.');
    expect(card).toHaveTextContent('The endpoint is reachable.');
    await userEvent.click(card);
    expect(selected).toHaveBeenCalledWith(worker.id);
  });

  it('retains the selected list name when the first detail response omits it without restoring stale task or status', async () => {
    services.subagentsService.listSubagents.mockResolvedValue([{ ...worker, name: 'Authentication reviewer', task: 'Old assignment' }]);
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker, task: 'New assignment', state: 'closed' });
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Authentication reviewer: Ready' }));
    expect(await screen.findByRole('heading', { name: 'Authentication reviewer' })).toBeInTheDocument();
    expect(screen.queryByText('New assignment', { selector: '.subagent-inspector__task' })).not.toBeInTheDocument();
    expect(screen.getByText('Closed')).toBeInTheDocument();
    expect(screen.queryByText('Old assignment')).not.toBeInTheDocument();
  });

  it('commits a slow inspector snapshot during report bursts, then shows queued progress and a fresh child approval', async () => {
    let finishFirst: (value: typeof recovery) => void = () => {};
    let finishQueued: (value: unknown) => void = () => {};
    services.subagentsService.getSubagent.mockResolvedValueOnce({ ...worker, currentRunId: 'child-run', currentRunStatus: 'running' })
      .mockResolvedValue({ ...worker, currentRunId: 'child-run', currentRunStatus: 'running', currentRunStatusDetail: 'waiting_for_approval',
        reports: [{ id: 'report', subagentId: worker.id, childRunId: 'child-run', parentRunId: 'parent-run', sequence: 1,
          message: 'The worker found a pending schema action.', createdAt: '2026-10-21T20:00:00Z' }] });
    services.subagentsService.recoverRun.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { finishQueued = resolve; }));
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    await waitFor(() => expect(services.subagentsService.recoverRun).toHaveBeenCalledTimes(1));

    vi.useFakeTimers();
    await act(async () => {
      for (let index = 0; index < 20; index++) window.dispatchEvent(new Event('gaia:subagent-activity'));
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(services.subagentsService.recoverRun).toHaveBeenCalledTimes(1);
    await act(async () => { finishFirst(recovery); });
    vi.useRealTimers();
    expect(await screen.findByText('Working')).toBeInTheDocument();
    await waitFor(() => expect(services.subagentsService.recoverRun).toHaveBeenCalledTimes(2));
    await act(async () => { finishQueued({ ...recovery, statusDetail: 'waiting_for_approval',
      pendingApproval: { approvalRequestId: 'fresh-approval', status: 'pending', gatedToolCalls: [] } }); });

    expect(await screen.findByText('The worker found a pending schema action.')).toBeInTheDocument();
    expect(screen.getByText('Needs approval')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Approve child action' }));
    await waitFor(() => expect(services.subagentsService.decideApproval).toHaveBeenCalledWith('child-run', 'fresh-approval', 'approve', []));
  });

  it('bounds settled report and child-stream reads while immediately verifying stream completion', async () => {
    let finishStream: () => void = () => {};
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker, currentRunId: 'child-run', currentRunStatus: 'running' });
    services.subagentsService.watchRun.mockImplementationOnce(() => new Promise<void>(resolve => { finishStream = resolve; }));
    const view = render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    await waitFor(() => expect(services.subagentsService.watchRun).toHaveBeenCalled());
    const childChanged = services.subagentsService.watchRun.mock.calls[0][2] as () => void;
    services.subagentsService.getSubagent.mockClear();
    vi.useFakeTimers();
    for (let index = 0; index < 60; index++) {
      await act(async () => {
        window.dispatchEvent(new Event('gaia:subagent-activity'));
        childChanged();
        await vi.advanceTimersByTimeAsync(100);
      });
    }
    expect(services.subagentsService.getSubagent).toHaveBeenCalledTimes(2);
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker, latestRunId: 'child-run', latestRunStatus: 'completed' });
    await act(async () => { finishStream(); });
    expect(services.subagentsService.getSubagent).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Ready')).toBeInTheDocument();
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(services.subagentsService.getSubagent).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])('does not offer approval actions or confirmation for a detached latest Run (receipt=%s)', async hasReceipt => {
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker, latestRunId: 'child-run', latestRunStatus: 'running',
      latestRunStatusDetail: 'waiting_for_approval', currentRunStatus: 'running', currentRunStatusDetail: 'waiting_for_approval' });
    services.subagentsService.recoverRun.mockResolvedValue({ ...recovery, statusDetail: 'waiting_for_approval',
      pendingApproval: { approvalRequestId: 'child-approval', status: 'pending' } });
    if (hasReceipt) services.subagentsService.getApprovalReceipt.mockReturnValue({ runId: 'child-run', requestId: 'child-approval', decision: 'approve', toolIdentities: [] });
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    await screen.findByText('Transcript: child-conversation');
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.queryByText('Confirming decision')).not.toBeInTheDocument();
    expect(screen.queryByText('Needs approval')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve child action' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reject child action' })).not.toBeInTheDocument();
    expect(services.subagentsService.decideApproval).not.toHaveBeenCalled();
  });

  it.each(['approve', 'reject'] as const)('does not reoffer an acknowledged %s decision from a stale successful refresh', async choice => {
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker, currentRunId: 'child-run',
      currentRunStatus: 'running', currentRunStatusDetail: 'waiting_for_approval' });
    let requestId = 'child-approval';
    services.subagentsService.recoverRun.mockImplementation(async () => ({ ...recovery,
      statusDetail: 'waiting_for_approval', pendingApproval: { approvalRequestId: requestId, status: 'pending', gatedToolCalls: [] } }));
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    await userEvent.click(await screen.findByRole('button', { name: `${choice === 'approve' ? 'Approve' : 'Reject'} child action` }));

    await screen.findByText('Confirming decision');
    expect(screen.queryByRole('button', { name: 'Approve child action' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reject child action' })).not.toBeInTheDocument();
    expect(services.subagentsService.decideApproval).toHaveBeenCalledWith('child-run', 'child-approval', choice, []);
    await waitFor(() => expect(services.subagentsService.watchRun).toHaveBeenCalled());
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(services.subagentsService.recoverRun).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole('button', { name: 'Approve child action' })).not.toBeInTheDocument();

    services.subagentsService.getApprovalReceipt.mockImplementation((runId, approvalId) => runId === 'child-run'
      && (!approvalId || approvalId === 'child-approval')
      ? { runId, requestId: 'child-approval', decision: choice, toolIdentities: [] } : undefined);
    await userEvent.click(screen.getByRole('button', { name: '← All subagents' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Subagent: Ready' }));
    expect(await screen.findByText('Confirming decision')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve child action' })).not.toBeInTheDocument();

    requestId = 'next-approval';
    fireEvent(window, new Event('online'));
    expect(await screen.findByRole('button', { name: 'Approve child action' })).toBeInTheDocument();
    expect(screen.getByText('Needs approval')).toBeInTheDocument();
  });

  it('recovers workers from the parent server query and refreshes after reconnect', async () => {
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    expect(await screen.findByRole('button', { name: /Subagent: Ready/ })).toBeInTheDocument();
    expect(services.subagentsService.listSubagents).toHaveBeenCalledWith('parent-run', expect.any(AbortSignal));
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(services.subagentsService.listSubagents).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByRole('button', { name: /Subagent: Ready/ }));
    expect(await screen.findByText('Transcript: child-conversation')).toBeInTheDocument();
    expect(services.messageService.getMessagesByConversationId).toHaveBeenCalledWith('child-conversation', { includeIntermediate: true });
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(services.subagentsService.stopCurrentWork).not.toHaveBeenCalled();
    expect(services.subagentsService.close).not.toHaveBeenCalled();
  });

  it('refreshes terminal state when the parent settles during an outstanding query', async () => {
    let finishFirst: (value: unknown[]) => void = () => {};
    services.subagentsService.listSubagents
      .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
      .mockResolvedValueOnce([{ ...worker, state: 'closed', latestUpdate: 'Review complete' }]);

    const view = render(<SubagentsPanel parentRunId="parent-run" active />);
    await waitFor(() => expect(services.subagentsService.listSubagents).toHaveBeenCalledTimes(1));
    view.rerender(<SubagentsPanel parentRunId="parent-run" active={false} />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    expect(await screen.findByRole('button', { name: 'Subagent: Closed' })).toBeInTheDocument();

    await act(async () => { finishFirst([{ ...worker, currentRunId: 'outdated-run' }]); });
    expect(screen.getByRole('button', { name: 'Subagent: Closed' })).toBeInTheDocument();
  });

  it('returns keyboard focus to the selected subagent after leaving its details', async () => {
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Subagent: Ready' }));
    await screen.findByText('Transcript: child-conversation');

    await userEvent.click(screen.getByRole('button', { name: '← All subagents' }));
    expect(await screen.findByRole('button', { name: 'Subagent: Ready' })).toHaveFocus();
    expect(services.subagentsService.close).not.toHaveBeenCalled();
  });

  it('reviews child approvals inside an existing dialog without opening a second overlay', async () => {
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker, currentRunId: 'child-run' });
    services.subagentsService.recoverRun.mockResolvedValue({ ...recovery,
      pendingApproval: { approvalRequestId: 'child-approval', status: 'pending' } });
    render(<div role="dialog" aria-label="Live activity"><SubagentsPanel parentRunId="parent-run" embedded /></div>);

    const launcher = await screen.findByRole('button', { name: /Subagents.*total/ });
    await userEvent.click(launcher);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'Subagents 1' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Subagent: Ready/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve child action' }));
    await waitFor(() => expect(services.subagentsService.decideApproval)
      .toHaveBeenCalledWith('child-run', 'child-approval', 'approve', []));

    await userEvent.click(launcher);
    expect(screen.queryByRole('region', { name: 'Subagents 1' })).not.toBeInTheDocument();
    expect(services.subagentsService.stopCurrentWork).not.toHaveBeenCalled();
    expect(services.subagentsService.close).not.toHaveBeenCalled();
  });

  it('exposes latest progress and model metadata to screen readers', async () => {
    services.subagentsService.listSubagents.mockResolvedValue([{
      ...worker, task: 'Review the API', latestUpdate: 'Checking response compatibility', model: 'test/model',
    }]);
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));

    expect(await screen.findByRole('button', { name: 'Review the API: Ready' }))
      .toHaveAccessibleDescription(/Checking response compatibility.*test\/model/);
  });

  it('renders progress formatting without embedding links inside the worker button', async () => {
    services.subagentsService.listSubagents.mockResolvedValue([{
      ...worker, latestUpdate: '**Verified** [report](https://example.test/report) and `checks`.',
    }]);
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    const row = await screen.findByRole('button', { name: 'Subagent: Ready' });
    expect(row).toHaveAccessibleDescription(/Verified report and checks/);
    expect(row.querySelector('a')).toBeNull();
    expect(row.querySelector('strong')).toHaveTextContent('Verified');
  });

  it('keeps the full assignment and history accessible behind a concise heading without terminal actions', async () => {
    const task = 'Review the API. Preserve the existing contracts and include the migration details.';
    const completeTask = `${task} ${'Validate the related behavior. '.repeat(12)}`;
    const closed = { ...worker, task, state: 'closed', model: 'test/model', instructions: 'Inspect the schema.', sharedContext: 'assignment',
      createdAt: '2026-10-23T10:00:00Z', lastActivityAt: '2026-10-23T11:00:00Z' };
    services.subagentsService.listSubagents.mockResolvedValue([closed]);
    services.subagentsService.getSubagent.mockResolvedValue(closed);
    services.messageService.getMessagesByConversationId.mockResolvedValue([
      { role: 'user', content: [{ type: 'text', text: completeTask }, { type: 'text', text: 'Return the complete report.' }] },
      { role: 'user', content: [{ type: 'text', text: 'This is a later follow-up.' }] },
    ]);
    render(<SubagentsPanel parentRunId="parent-run" />);

    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: `${task}: Closed` }));
    expect(await screen.findByRole('heading', { name: 'Review the API.' })).toBeInTheDocument();
    expect(screen.queryByText('Original assignment', { selector: 'summary' })).not.toBeInTheDocument();
    expect(screen.getByText(`${completeTask} Return the complete report.`.replace(/\s+/g, ' ').trim())).toBeVisible();
    const details = screen.getByText('Details and instructions', { selector: 'summary' }).closest('details')!;
    expect(within(details).getByText('test/model')).not.toBeVisible();
    expect(within(details).getByText(/Created/)).not.toBeVisible();
    expect(within(details).getByText(/Last active/)).not.toBeVisible();
    await userEvent.click(within(details).getByText('Details and instructions'));
    expect(within(details).getByText('test/model')).toBeVisible();
    expect(within(details).getByText(/Created/)).toBeVisible();
    expect(within(details).getByText(/Last active/)).toBeVisible();
    expect(screen.getByText('Inspect the schema.')).toBeVisible();
    expect(screen.queryByText('Technical details', { selector: 'summary' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop current work' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close subagent' })).not.toBeInTheDocument();
    expect(screen.getByText('Transcript: child-conversation')).toBeInTheDocument();
  });

  it('retains an acknowledged closure when the following refresh fails', async () => {
    services.subagentsService.getSubagent.mockResolvedValueOnce({ ...worker, currentRunId: 'child-run' })
      .mockRejectedValue(new Error('Refresh unavailable'));
    services.subagentsService.recoverRun.mockResolvedValue({ ...recovery,
      pendingApproval: { approvalRequestId: 'child-approval', status: 'pending' } });
    render(<SubagentsPanel parentRunId="parent-run" />);

    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Close subagent' }));
    expect(await screen.findByText('Refresh unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop current work' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close subagent' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve child action' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Follow up')).not.toBeInTheDocument();
    expect(screen.getByText('Transcript: child-conversation')).toBeInTheDocument();
  });

  it('holds stale action controls after an accepted stop until canonical refresh succeeds', async () => {
    services.subagentsService.getSubagent.mockResolvedValueOnce({ ...worker, currentRunId: 'child-run' })
      .mockRejectedValue(new Error('Refresh unavailable'));
    services.subagentsService.stopCurrentWork.mockResolvedValue(undefined);
    render(<SubagentsPanel parentRunId="parent-run" active />);

    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop current work' }));
    expect(await screen.findByText('Refresh unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop current work' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close subagent' })).toBeDisabled();
    expect(screen.getByLabelText('Follow up')).toBeDisabled();

    services.subagentsService.getSubagent.mockResolvedValue(worker);
    await userEvent.click(screen.getByRole('button', { name: 'Retry connection' }));
    await waitFor(() => expect(screen.getByLabelText('Follow up')).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Stop current work' })).not.toBeInTheDocument();
  });

  it('reserves follow-up for all activity and retains its draft while browsing assignments', async () => {
    render(<SubagentsPanel parentRunId="parent-run" active />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    await userEvent.type(await screen.findByLabelText('Follow up'), 'Keep this draft');

    await userEvent.click(screen.getByRole('button', { name: /Assignments 1/ }));
    expect(screen.queryByLabelText('Follow up')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send follow-up' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /View activity/ }));
    expect(await screen.findByRole('heading', { name: 'Assignment activity' })).toBeVisible();
    expect(screen.queryByLabelText('Follow up')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '← Back to all activity' }));
    expect(await screen.findByLabelText('Follow up')).toHaveValue('Keep this draft');
    expect(screen.getByLabelText('Follow up')).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: /Assignments 1/ }));
    await userEvent.click(screen.getByRole('button', { name: 'All activity' }));
    expect(await screen.findByLabelText('Follow up')).toHaveValue('Keep this draft');
    expect(services.subagentsService.followUp).not.toHaveBeenCalled();
  });

  it('retains a follow-up idempotency key after an uncertain response', async () => {
    services.subagentsService.followUp.mockRejectedValueOnce(new Error('Response lost')).mockResolvedValueOnce({ id: 'child-run-2' });
    render(<SubagentsPanel parentRunId="parent-run" active />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    await userEvent.type(await screen.findByLabelText('Follow up'), 'Continue the investigation');
    await userEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));
    expect(await screen.findByText('Response lost')).toBeInTheDocument();
    const firstOperation = services.subagentsService.followUp.mock.calls[0];
    services.subagentsService.getPendingFollowUp.mockReturnValue({ text: 'Continue the investigation', key: firstOperation[2], parentRunId: 'parent-run' });
    await userEvent.click(screen.getByRole('button', { name: '← All subagents' }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    expect(await screen.findByLabelText('Follow up')).toHaveValue('Continue the investigation');
    await userEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));
    await waitFor(() => expect(services.subagentsService.followUp).toHaveBeenCalledTimes(2));
    const [first, second] = services.subagentsService.followUp.mock.calls;
    expect(first).toEqual(second);
    expect(first).toEqual(['worker-1', [{ type: 'text', text: 'Continue the investigation' }], expect.any(String), 'parent-run']);
  });

  it('recovers worker-authored reports in activity and deduplicates replay', async () => {
    const report = { id: 'report-1', subagentId: worker.id, childRunId: 'child-run', parentRunId: 'new-parent',
      sequence: 4, message: '**Verified** the migration', createdAt: '2026-10-21T20:00:00Z' };
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker, reports: [report, report] });
    services.subagentsService.listRuns.mockResolvedValue([{ id: 'child-run', status: 'completed', parentRunId: 'new-parent' }]);
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    expect(await screen.findByText(/the migration/)).toBeVisible();
    expect(screen.getAllByText(/the migration/)).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Activity' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Assignment history' })).not.toBeInTheDocument();
    vi.useFakeTimers();
    await act(async () => {
      fireEvent(window, new Event('gaia:subagent-activity'));
      await vi.advanceTimersByTimeAsync(3_000);
    });
    vi.useRealTimers();
    await waitFor(() => expect(services.subagentsService.getSubagent).toHaveBeenCalledTimes(2));
    expect(screen.getAllByText(/the migration/)).toHaveLength(1);
    expect(within(screen.getByRole('region', { name: 'Subagent activity timeline' })).getByRole('status', { name: 'Work outcome' })).toHaveTextContent('Completed');
  });

  it('retains an idle worker while disabling follow-up between parent tasks', async () => {
    const view = render(<SubagentsPanel parentRunId="parent-run" active />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    expect(await screen.findByLabelText('Follow up')).toBeEnabled();
    await userEvent.type(screen.getByLabelText('Follow up'), 'Keep this draft');
    view.rerender(<SubagentsPanel parentRunId="parent-run" />);
    expect(screen.getByLabelText('Follow up')).toHaveValue('Keep this draft');
    expect(screen.getByLabelText('Follow up')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send follow-up' })).toBeDisabled();
    expect(screen.getByText(/Available for another assignment when the next parent task is active/)).toBeVisible();
    expect(screen.getByText('Transcript: child-conversation')).toBeVisible();
    expect(services.subagentsService.followUp).not.toHaveBeenCalled();
  });

  it('recovers the previous parent operation without sending a new assignment and retains a rejected draft', async () => {
    const pending = { text: 'Original draft', key: 'original-key', parentRunId: 'old-parent' };
    services.subagentsService.getPendingFollowUp.mockReturnValue(pending);
    services.subagentsService.recoverPendingFollowUp.mockImplementation(async () => {
      services.subagentsService.getPendingFollowUp.mockReturnValue(undefined);
      throw new Error('Original parent completed before admission');
    });
    render(<SubagentsPanel parentRunId="parent-run" active />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    expect(await screen.findByLabelText('Follow up')).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Recover previous follow-up' }));
    expect(await screen.findByText('Original parent completed before admission')).toBeVisible();
    expect(services.subagentsService.recoverPendingFollowUp).toHaveBeenCalledExactlyOnceWith('worker-1');
    expect(screen.getByLabelText('Follow up')).toBeEnabled();
    expect(screen.getByLabelText('Follow up')).toHaveValue('Original draft');
    expect(services.subagentsService.followUp).not.toHaveBeenCalled();
  });

  it('shows retained worker creation and last activity without treating idle retention as execution time', async () => {
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker, createdAt: '2026-10-20T12:00:00Z',
      lastActivityAt: '2026-10-20T12:00:07Z', latestRunStatus: 'completed' });
    services.subagentsService.listRuns.mockResolvedValue([{ id: 'child-run', status: 'completed',
      createdAt: '2026-10-20T12:00:02Z', completedAt: '2026-10-20T12:00:07Z' }]);
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    expect(await screen.findByText(/^Created /)).not.toBeVisible();
    await userEvent.click(screen.getByText('Details and instructions', { selector: 'summary' }));
    expect(screen.getByText(/^Created /)).toBeVisible();
    expect(screen.getByText(/^Last active /)).toBeVisible();
    expect(screen.queryByText(/^Elapsed /)).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Work outcome' })).toHaveTextContent('Completed · 5s');
  });

  it('targets the actual child run for approvals and stop, while closing targets the worker', async () => {
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker, currentRunId: 'child-run' });
    services.subagentsService.recoverRun.mockResolvedValue({ ...recovery, pendingApproval: { approvalRequestId: 'child-approval', status: 'pending' } });
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Approve child action' }));
    await waitFor(() => expect(services.subagentsService.decideApproval).toHaveBeenCalledWith('child-run', 'child-approval', 'approve', []));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop current work' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Stop current work' }));
    expect(services.subagentsService.stopCurrentWork).toHaveBeenCalledWith('worker-1', 'child-run');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close subagent' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Close subagent' }));
    expect(services.subagentsService.close).toHaveBeenCalledWith('worker-1');
    expect(services.subagentsService.watchRun).toHaveBeenCalledWith('child-run', 7, expect.any(Function), expect.any(AbortSignal));
  });

  it('opens an event stream from the recovered child cursor', async () => {
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker, currentRunId: 'child-run' });
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    await waitFor(() => expect(services.subagentsService.watchRun).toHaveBeenCalledWith('child-run', 7, expect.any(Function), expect.any(AbortSignal)));
  });

  it('refreshes changed work after a stale Stop and keeps its explanation visible across refreshes', async () => {
    services.subagentsService.getSubagent.mockResolvedValueOnce({ ...worker, currentRunId: 'displayed-run' })
      .mockResolvedValue({ ...worker, currentRunId: 'new-run', task: 'New assignment' });
    services.subagentsService.stopCurrentWork.mockRejectedValueOnce(new SubagentCurrentWorkChangedError());
    render(<SubagentsPanel parentRunId="parent-run" />);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents.*total/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Subagent: Ready/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop current work' }));

    expect(services.subagentsService.stopCurrentWork).toHaveBeenCalledExactlyOnceWith('worker-1', 'displayed-run');
    expect(await screen.findByRole('heading', { name: 'New assignment' })).toBeInTheDocument();
    const notice = "The subagent's current work changed. Review its current activity before stopping.";
    expect(screen.getByText(notice)).toBeInTheDocument();
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(services.subagentsService.getSubagent).toHaveBeenCalledTimes(3));
    expect(screen.getByText(notice)).toBeInTheDocument();
    expect(services.subagentsService.stopCurrentWork).toHaveBeenCalledTimes(1);
  });
});
