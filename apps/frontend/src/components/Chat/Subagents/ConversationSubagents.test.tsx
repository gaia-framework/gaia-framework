import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunDto, SubagentDto } from '@gaia-framework/browser-sdk';
import type { ChatMessage } from '../../../types';
import { ConversationSubagents } from './ConversationSubagents';
import { ConversationSubagentsButton } from './ConversationSubagentsButton';
import { SubagentsPanel } from './SubagentsPanel';
import { useSubagentConversation } from './SubagentConversationContext';

const { services } = vi.hoisted(() => ({ services: {
  authService: { synchronizeBrowserSession: vi.fn() },
  subagentsService: { listSubagents: vi.fn(), findActiveParentRun: vi.fn(), getParentRun: vi.fn(), getSubagent: vi.fn(), listRuns: vi.fn(), recoverRun: vi.fn(),
    watchRun: vi.fn(), followUp: vi.fn(), getPendingFollowUp: vi.fn(), getApprovalReceipt: vi.fn(), stopCurrentWork: vi.fn(), close: vi.fn() },
  messageService: { getMessagesByConversationId: vi.fn() },
} }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => services }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../../hooks/useConversationImageRecovery', () => ({ useConversationImageRecovery: () => vi.fn() }));
vi.mock('../Messages/MessageList', () => ({ default: ({ conversationId }: { conversationId: string }) => <p>Transcript: {conversationId}</p> }));

const parents: RunDto[] = [
  { id: 'parent-a', conversationId: 'chat', status: 'completed', triggerMessageId: 'assignment-a' },
  { id: 'parent-b', conversationId: 'chat', status: 'running', triggerMessageId: 'assignment-b' },
];
const messages = ['Inspect configuration', 'Verify the calculations'].map((text, index) => ({
  id: `assignment-${index ? 'b' : 'a'}`, role: 'user', conversationId: 'chat', content: [{ type: 'text', text }],
})) as ChatMessage[];
const worker = (id: string, parentRunId: string, status: string): SubagentDto => ({
  id, parentRunId, rootRunId: parentRunId, conversationId: `child-${id}`, task: `Worker ${id}`, state: status === 'completed' ? 'closed' : 'open',
  latestRunId: `run-${id}`, latestRunStatus: status, currentRunId: status === 'running' ? `run-${id}` : null,
  currentRunStatus: status === 'running' ? status : undefined, revision: 1, createdAt: '2026-10-21T19:00:00Z',
} as SubagentDto);

const renderConversation = (conversationId = 'chat', runs = parents) => <ConversationSubagents conversationId={conversationId}
  parents={runs} activeRunId={runs.find(run => run.conversationId === conversationId && run.status === 'running')?.id} messages={messages}>
  {runs.map(run => <SubagentsPanel key={run.id} parentRunId={run.id} />)}
</ConversationSubagents>;

function OpenOlderTask() {
  const activity = useSubagentConversation();
  return <button onClick={() => activity?.open('older-parent')}>Inspect older task</button>;
}

describe('Conversation subagent navigation', () => {
  afterEach(() => { vi.useRealTimers(); });
  beforeEach(() => {
    vi.clearAllMocks();
    services.authService.synchronizeBrowserSession.mockResolvedValue(undefined);
    services.subagentsService.findActiveParentRun.mockImplementation(async (_conversationId, preferredRunId) => preferredRunId
      ? { id: preferredRunId, conversationId: 'chat', status: 'running' } : undefined);
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    services.subagentsService.listSubagents.mockImplementation(async id => [worker(id === 'parent-a' ? 'one' : 'two', id, id === 'parent-a' ? 'completed' : 'running')]);
    services.subagentsService.getSubagent.mockImplementation(async id => worker(id, id === 'one' ? 'parent-a' : 'parent-b', 'completed'));
    services.subagentsService.listRuns.mockResolvedValue([]);
    services.subagentsService.getPendingFollowUp.mockReturnValue(undefined);
    services.messageService.getMessagesByConversationId.mockResolvedValue([]);
    services.subagentsService.recoverRun.mockResolvedValue({ runId: 'run-one', status: 'completed', latestSequence: 1 });
    services.subagentsService.watchRun.mockImplementation(() => new Promise(() => {}));
  });

  it('shows one sign-in notice for shared authentication failures while preserving the cached workers', async () => {
    const retry = vi.fn();
    services.subagentsService.findActiveParentRun.mockRejectedValue(Object.assign(new Error('Missing authentication'), { status: 401 }));
    render(<ConversationSubagents conversationId="chat" parents={parents} messages={messages} historyAuthenticationRequired
      activity={{ conversationId: 'chat', retry, groups: parents.map(run => ({ run, title: run.id,
        workers: [worker(run.id, run.id, 'completed')], error: 'Missing authentication', authenticationRequired: true })) }}>
      <ConversationSubagentsButton />
    </ConversationSubagents>);
    await userEvent.click(screen.getByRole('button', { name: 'Conversation subagents' }));
    expect(await screen.findByText('Sign in again to refresh access.')).toBeVisible();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByText(/Missing authentication/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in again' })).toHaveAttribute('target', '_blank');
    expect(screen.getByRole('link', { name: 'Sign in again' })).toHaveAttribute('href', '/login?redirect=%2Fconversations%2Fchat');
    expect(screen.getByRole('button', { name: 'Worker parent-a: Closed' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry connection' }));
    expect(retry).toHaveBeenCalledOnce();
    expect(services.subagentsService.followUp).not.toHaveBeenCalled();
  });

  it('opens conversation activity without a message launcher and returns focus on close', async () => {
    const view = render(<ConversationSubagents conversationId="chat" parents={parents} messages={messages}>
      <ConversationSubagentsButton />
    </ConversationSubagents>);
    const button = screen.getByRole('button', { name: 'Conversation subagents' });
    await userEvent.click(button);
    expect(await screen.findByRole('button', { name: 'Worker one: Closed' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Worker two: Working' })).toBeVisible();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(button).toHaveFocus());
    view.rerender(<ConversationSubagents conversationId="empty" parents={[]} messages={[]}>
      <ConversationSubagentsButton />
    </ConversationSubagents>);
    await userEvent.click(screen.getByRole('button', { name: 'Conversation subagents' }));
    expect(screen.getByText('No subagent activity found in this conversation.')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Inspect configuration' })).not.toBeInTheDocument();
    expect(services.subagentsService.followUp).not.toHaveBeenCalled();
  });

  it('retains the selected worker and unsent draft when browser-session synchronization fails', async () => {
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker('one', 'parent-a', 'completed'), state: 'open', parentConversationId: 'chat' });
    services.authService.synchronizeBrowserSession.mockRejectedValue(new Error('Not signed in'));
    const retryHistory = vi.fn();
    const content = (authenticationRequired: boolean) => <ConversationSubagents conversationId="chat" parents={parents}
      activeRunId="parent-b" messages={messages} historyAuthenticationRequired={authenticationRequired} onRetryHistory={retryHistory}>
      <ConversationSubagentsButton />
    </ConversationSubagents>;
    const view = render(content(false));
    await userEvent.click(screen.getByRole('button', { name: 'Conversation subagents' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Worker one: Closed' }));
    const input = await screen.findByLabelText('Follow up');
    await userEvent.type(input, 'Keep my unsent follow-up');
    view.rerender(content(true));
    const reads = services.subagentsService.getSubagent.mock.calls.length;
    const groups = services.subagentsService.listSubagents.mock.calls.length;

    await userEvent.click(screen.getByRole('button', { name: 'Retry connection' }));

    expect(await screen.findByText('Access is still unavailable. Finish signing in, then retry.')).toBeVisible();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(input).toHaveValue('Keep my unsent follow-up');
    expect(input).toBeDisabled();
    expect(screen.getByText('Transcript: child-one')).toBeVisible();
    expect(retryHistory).not.toHaveBeenCalled();
    expect(services.subagentsService.getSubagent).toHaveBeenCalledTimes(reads);
    expect(services.subagentsService.listSubagents).toHaveBeenCalledTimes(groups);
    expect(services.subagentsService.followUp).not.toHaveBeenCalled();
  });

  it('opens the same overview from either response and focuses its member', async () => {
    render(renderConversation());
    const runLaunchers = await screen.findAllByRole('region', { name: 'Subagent activity' });
    const firstLauncher = within(runLaunchers[0]).getByRole('button', { name: /Subagents/ });
    await userEvent.click(firstLauncher);
    expect(screen.queryByRole('button', { name: 'Conversation subagents' })).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Worker one: Closed' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Worker two: Working' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Worker one: Closed' }));
    expect(await screen.findByText('Transcript: child-one')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(firstLauncher).toHaveFocus());
    const runLauncher = screen.getAllByRole('region', { name: 'Subagent activity' })[1];
    await userEvent.click(within(runLauncher).getByRole('button', { name: /Subagents/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Worker two: Working' })).toHaveFocus());
    expect(screen.queryByRole('heading', { name: 'Verify the calculations' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Inspect configuration' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(await screen.findByRole('button', { name: 'Worker one: Closed' })).toBeVisible();
    expect(services.subagentsService.close).not.toHaveBeenCalled();
    expect(services.subagentsService.stopCurrentWork).not.toHaveBeenCalled();
  });

  it('keeps the selected worker and draft across parent tasks and routes reuse to the active parent', async () => {
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker('one', 'parent-a', 'completed'), state: 'open', parentConversationId: 'chat' });
    services.subagentsService.followUp.mockResolvedValue({ id: 'reused-child', parentRunId: 'parent-next' });
    const view = render(renderConversation());
    const launcher = (await screen.findAllByRole('region', { name: 'Subagent activity' }))[0];
    await userEvent.click(within(launcher).getByRole('button', { name: /Subagents/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Worker one: Closed' }));
    await userEvent.type(await screen.findByLabelText('Follow up'), 'Continue with the next task');
    view.rerender(renderConversation('chat', parents.map(run => ({ ...run, status: 'completed' }))));
    expect(screen.getByLabelText('Follow up')).toBeDisabled();
    expect(screen.getByText('Transcript: child-one')).toBeVisible();
    const nextParent: RunDto = { id: 'parent-next', conversationId: 'chat', status: 'running' };
    view.rerender(renderConversation('chat', [...parents.map(run => ({ ...run, status: 'completed' as const })), nextParent]));
    expect(screen.getByLabelText('Follow up')).toHaveValue('Continue with the next task');
    await waitFor(() => expect(screen.getByLabelText('Follow up')).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));
    expect(services.subagentsService.followUp).toHaveBeenCalledWith('one', [{ type: 'text', text: 'Continue with the next task' }], expect.any(String), 'parent-next');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('routes an old worker inspector to a verified native-created parent absent from local state and worker history', async () => {
    const active = { id: 'native-parent', conversationId: 'chat', status: 'running' };
    services.subagentsService.findActiveParentRun.mockResolvedValue(active);
    services.subagentsService.getSubagent.mockResolvedValue({ ...worker('one', 'parent-a', 'completed'), state: 'open' });
    services.subagentsService.followUp.mockResolvedValue({ id: 'new-child', parentRunId: active.id });
    render(renderConversation('chat', [parents[0]]));
    const launcher = await screen.findByRole('region', { name: 'Subagent activity' });
    await userEvent.click(within(launcher).getByRole('button', { name: /Subagents/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Worker one: Closed' }));
    await waitFor(() => expect(screen.getByLabelText('Follow up')).toBeEnabled());
    expect(services.subagentsService.findActiveParentRun).toHaveBeenCalledWith('chat', undefined, expect.any(AbortSignal));
    await userEvent.type(screen.getByLabelText('Follow up'), 'Continue from this native task');
    await userEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));
    expect(services.subagentsService.followUp).toHaveBeenCalledWith('one', [{ type: 'text', text: 'Continue from this native task' }], expect.any(String), 'native-parent');
    services.subagentsService.findActiveParentRun.mockResolvedValue(undefined);
    vi.useFakeTimers();
    await act(async () => {
      fireEvent(window, new Event('gaia:subagent-activity'));
      await vi.advanceTimersByTimeAsync(5_000);
    });
    vi.useRealTimers();
    await waitFor(() => expect(screen.getByLabelText('Follow up')).toBeDisabled());
  });

  it('reports active work and approvals together instead of hiding active workers', async () => {
    services.subagentsService.listSubagents.mockResolvedValue([
      worker('working', 'parent-b', 'running'),
      { ...worker('approval', 'parent-b', 'running'), currentRunStatusDetail: 'waiting_for_approval' },
    ]);
    render(renderConversation('chat', [parents[1]]));
    const launcher = await screen.findByRole('region', { name: 'Subagent activity' });
    expect(within(launcher).getByRole('button', { name: /2 active · 1 need approval/ })).toBeVisible();
  });

  it('shows a reused worker once in conversation discovery and preserves each response membership', async () => {
    const retained = { ...worker('retained', 'parent-a', 'completed'), name: 'Authentication reviewer', state: 'open', task: 'Latest assignment', revision: 3 } as SubagentDto;
    services.subagentsService.listSubagents.mockResolvedValue([retained]);
    services.subagentsService.getSubagent.mockResolvedValue(retained);
    render(<ConversationSubagents conversationId="chat" parents={parents} messages={messages}>
      <ConversationSubagentsButton />
      {parents.map(parent => <SubagentsPanel key={parent.id} parentRunId={parent.id} />)}
    </ConversationSubagents>);
    await userEvent.click(screen.getByRole('button', { name: 'Conversation subagents' }));
    expect(await screen.findAllByRole('button', { name: 'Authentication reviewer: Completed' })).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: 'Inspect configuration' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Verify the calculations' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Authentication reviewer: Completed' }));
    expect(await screen.findByRole('region', { name: 'Subagent activity timeline' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: '← All subagents' }));
    expect(screen.getByRole('button', { name: 'Authentication reviewer: Completed' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    const launchers = screen.getAllByRole('region', { name: 'Subagent activity' });
    await userEvent.click(within(launchers[1]).getByRole('button', { name: /Subagents/ }));
    expect(screen.queryByRole('heading', { name: 'Verify the calculations' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Authentication reviewer: Completed' })).toHaveFocus());
    expect(screen.queryByRole('heading', { name: 'Inspect configuration' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Authentication reviewer: Completed' })).toHaveLength(1);
  });

  it('discards delayed responses and open inspection when switching conversations', async () => {
    let finish: (value: SubagentDto[]) => void = () => {};
    services.subagentsService.listSubagents.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const view = render(renderConversation('chat', [parents[0]]));
    await waitFor(() => expect(services.subagentsService.listSubagents).toHaveBeenCalled());
    view.rerender(renderConversation('other-chat', parents));
    await act(async () => { finish([worker('private-old', 'parent-a', 'completed')]); });
    expect(screen.queryByRole('button', { name: /Conversation subagents/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/private-old/)).not.toBeInTheDocument();
  });

  it('retains partial history and gives an explicit retry when one parent cannot refresh', async () => {
    services.subagentsService.listSubagents.mockImplementation(async id => {
      if (id === 'parent-b') throw new Error('Unable to refresh this task.');
      return [worker('one', id, 'completed')];
    });
    render(renderConversation());
    const launchers = await screen.findAllByRole('region', { name: 'Subagent activity' });
    await userEvent.click(within(launchers[0]).getByRole('button', { name: /Subagents/ }));
    expect(await screen.findByRole('button', { name: 'Worker one: Closed' })).toBeVisible();
    expect(screen.getByText(/Unable to refresh this task/)).toBeVisible();
    services.subagentsService.listSubagents.mockImplementation(async id => [worker(id === 'parent-b' ? 'recovered' : 'one', id, 'completed')]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Worker recovered: Closed' })).toBeVisible();
  });
  it('preserves an older Run launcher outside the recent conversation history', async () => {
    const older: RunDto = { id: 'older-parent', conversationId: 'chat', status: 'completed', createdAt: '2026-10-20T12:00:00Z' };
    services.subagentsService.getParentRun.mockResolvedValue(older);
    render(<ConversationSubagents conversationId="chat" parents={[]} messages={[]}>
      <SubagentsPanel parentRunId={older.id} />
    </ConversationSubagents>);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents/ }));
    expect(await screen.findByRole('button', { name: 'Worker two: Working' })).toBeVisible();
    expect(services.subagentsService.getParentRun).toHaveBeenCalledWith(older.id, expect.any(AbortSignal));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('does not admit a foreign conversation returned for an older parent lookup', async () => {
    services.subagentsService.getParentRun.mockResolvedValue({ id: 'foreign-parent', conversationId: 'other-chat', status: 'completed' });
    render(<ConversationSubagents conversationId="chat" parents={[]} messages={[]}>
      <SubagentsPanel parentRunId="foreign-parent" />
    </ConversationSubagents>);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents/ }));
    expect(await screen.findByText('This task is not available in this conversation.')).toBeVisible();
    expect(screen.queryByRole('heading', { name: /Task from/ })).not.toBeInTheDocument();
  });

  it('reuses supplied call activity and fetches only an additionally inspected older parent', async () => {
    const older: RunDto = { id: 'older-parent', conversationId: 'chat', status: 'completed', createdAt: '2026-10-20T12:00:00Z' };
    services.subagentsService.getParentRun.mockResolvedValue(older);
    render(<ConversationSubagents conversationId="chat" parents={parents} messages={messages}
      activity={{ conversationId: 'chat', groups: [{ run: parents[1], title: 'Shared call task',
        workers: [worker('shared', 'parent-b', 'running')] }], retry: vi.fn() }}>
      <OpenOlderTask />
    </ConversationSubagents>);
    expect(screen.queryByRole('button', { name: /Conversation subagents/ })).not.toBeInTheDocument();
    expect(services.subagentsService.listSubagents).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Inspect older task' }));
    expect(await screen.findByRole('button', { name: 'Worker two: Working' })).toBeVisible();
    expect(services.subagentsService.listSubagents).toHaveBeenCalledExactlyOnceWith(older.id, expect.any(AbortSignal), expect.any(Function));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('uses shared canonical state for an older response membership from a separate cache', async () => {
    const older: RunDto = { id: 'older-parent', conversationId: 'chat', status: 'completed', createdAt: '2026-10-20T12:00:00Z' };
    services.subagentsService.getParentRun.mockResolvedValue(older);
    const canonical = { ...worker('retained', 'parent-b', 'running'), name: 'Reviewer', task: 'Current assignment', revision: 3 };
    services.subagentsService.listSubagents.mockResolvedValue([{ ...canonical, task: 'Obsolete assignment', revision: 1, currentRunId: null, currentRunStatus: null, latestRunStatus: 'completed' }]);
    render(<ConversationSubagents conversationId="chat" parents={parents} messages={messages}
      activity={{ conversationId: 'chat', groups: [{ run: parents[1], title: 'Current call task', workers: [canonical] }], retry: vi.fn() }}>
      <OpenOlderTask />
    </ConversationSubagents>);
    await userEvent.click(screen.getByRole('button', { name: 'Inspect older task' }));
    expect(await screen.findByRole('button', { name: 'Reviewer: Working' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reviewer: Working' })).toHaveTextContent('Current assignment');
    expect(screen.queryByText('Obsolete assignment')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Current call task' })).not.toBeInTheDocument();
  });

  it('reuses the inspector inside call Activity without opening a second dialog', async () => {
    render(<div role="dialog" aria-label="Activity">
      <ConversationSubagents conversationId="chat" parents={parents} messages={messages} embedded>
        <p>Saved call task activity</p><SubagentsPanel parentRunId="parent-a" embedded />
      </ConversationSubagents>
    </div>);
    await userEvent.click(await screen.findByRole('button', { name: /Subagents/ }));
    expect(screen.getByRole('region', { name: 'Subagents 2' })).toHaveClass('dark', 'subagent-launcher');
    expect(screen.getByRole('button', { name: 'Worker one: Closed' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Worker two: Working' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Worker one: Closed' }));
    expect(await screen.findByText('Transcript: child-one')).toBeVisible();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: '← Back to call activity' }));
    expect(screen.getByText('Saved call task activity')).toBeVisible();
    expect(services.subagentsService.close).not.toHaveBeenCalled();
  });

  it('refreshes the current parent every activity tick even with a large history', async () => {
    const history = Array.from({ length: 60 }, (_, index) => ({ id: `history-${index}`, conversationId: 'chat', status: 'completed' } as RunDto));
    render(renderConversation('chat', [...history, parents[1]]));
    await waitFor(() => expect(services.subagentsService.listSubagents).toHaveBeenCalledTimes(61));
    services.subagentsService.listSubagents.mockClear();
    vi.useFakeTimers();
    await act(async () => {
      window.dispatchEvent(new Event('gaia:subagent-activity'));
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(services.subagentsService.listSubagents).toHaveBeenCalledExactlyOnceWith('parent-b', expect.any(AbortSignal), expect.any(Function));
  });

});
