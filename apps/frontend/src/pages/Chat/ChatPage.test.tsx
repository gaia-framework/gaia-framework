import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { useContext } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { MessagesContext } from '../../contexts/MessagesContext';
import { MessagesProvider } from '../../contexts/MessagesProvider';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatPage, { filterDisplayContent, mergeFetchedMessages } from './ChatPage';
import type { ChatMessage } from '../../types';
import type { RunDto } from '@gaia-framework/browser-sdk';

const useConversationMock = vi.fn();

describe('Live caption history identity', () => {
  const savedWebSources = { version: 1 as const, entries: [{ sourceRef: 'saved', toolInvocationId: 'search', url: 'https://example.com',
    observedKind: 'search_result' as const, observedAt: '2026-10-20T12:00:00Z', citedInAnswer: true }] };

  it('retains already-filtered source-only rows in the Chat page display pipeline', () => {
    const message: ChatMessage = { id: 'source-only', role: 'assistant', content: [], webSources: savedWebSources };
    const empty: ChatMessage = { id: 'empty', role: 'assistant', content: [] };

    expect(filterDisplayContent([message, empty], { showToolInvocations: false, showReasoningText: false })).toEqual([message]);
  });

  it('keeps distinct saved identities and their sources when history contains the same answer text', () => {
    const content = [{ type: 'text' as const, text: 'The same answer' }];
    const local: ChatMessage = { id: 'previous', sequence: 2, role: 'assistant', content, webSources: savedWebSources };
    const fetched: ChatMessage = { id: 'next', sequence: 3, role: 'assistant', content };

    const merged = mergeFetchedMessages([fetched], [local]);

    expect(merged).toHaveLength(2);
    expect(merged.find(message => message.id === 'previous')?.webSources).toEqual(savedWebSources);
    expect(merged.find(message => message.id === 'next')?.webSources).toBeUndefined();
  });

  it('does not transfer sources when a realtime timeline row is rebound to another saved identity', () => {
    const content = [{ type: 'text' as const, text: 'The same answer' }];
    const realtime = { source: { sessionId: 'call', entryId: 'entry' } };
    const local: ChatMessage = { id: 'previous', role: 'assistant', content, realtime, webSources: savedWebSources };
    const fetched: ChatMessage = { id: 'next', role: 'assistant', content, realtime };

    const merged = mergeFetchedMessages([fetched], [local]);

    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('next');
    expect(merged[0].webSources).toBeUndefined();
  });

  it('loads saved web sources on history and retains them through a sparse stale reload', () => {
    const webSources = { version: 1 as const, entries: [{ sourceRef: 'saved', toolInvocationId: 'search', url: 'https://example.com',
        observedKind: 'search_result' as const, observedAt: '2026-10-20T12:00:00Z', citedInAnswer: true }] };
    const message: ChatMessage = { id: 'saved', sequence: 2, role: 'assistant', webSources,
      content: [{ type: 'text', text: 'Saved answer' }] };
    const loaded = filterDisplayContent(mergeFetchedMessages([message], []), { showToolInvocations: false });

    expect(loaded[0].webSources).toEqual(webSources);

    const sparse = { ...message };

    delete sparse.webSources;

    expect(mergeFetchedMessages([sparse], loaded)[0].webSources).toEqual(webSources);
  });

  it.each(['assistant', 'user'] as const)('does not roll a %s Live caption back to a persisted prefix after its final update', (role) => {
    const voice = { sessionId: 'call', kind: 'spoken' as const };
    const source = { sessionId: 'call', entryId: 'entry' };
    const local: ChatMessage = { id: 'spoken', role, voice, realtime: { source },
      content: [{ type: 'text', contentItemId: 'entry', text: " I'm on it." }] };
    const stale: ChatMessage = { ...local, sequence: 14,
      content: [{ type: 'text', text: " I'm" }, { type: 'audio', url: '/original.wav', mimeType: 'audio/wav' }] };
    const merged = mergeFetchedMessages([stale], [local], 14);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id: 'spoken', sequence: 14, content: [
      { type: 'text', text: " I'm on it." }, { type: 'audio', url: '/original.wav' },
    ] });
    expect(mergeFetchedMessages([stale], merged, 14)[0].content[0]).toMatchObject({ text: " I'm on it." });
    const newer = { ...stale, content: [{ type: 'text' as const, text: " I'm on it. Here is the result." }] };

    expect(mergeFetchedMessages([newer], merged, 14)[0].content).toEqual(newer.content);
  });

  it('keeps history authoritative for corrected text and non-Live results', () => {
    const local: ChatMessage = { id: 'message', role: 'assistant',
      voice: { sessionId: 'call', kind: 'spoken' }, realtime: { source: { sessionId: 'call', entryId: 'entry' } },
      content: [{ type: 'text', text: 'Old longer text.' }] };
    const corrected = { ...local, content: [{ type: 'text' as const, text: 'Corrected.' }] };

    expect(mergeFetchedMessages([corrected], [local])[0].content).toEqual(corrected.content);

    for (const voice of [undefined, { sessionId: 'call', kind: 'task_result' as const }]) {
      const ordinary = { ...local, voice };
      const fetched = { ...ordinary, content: [{ type: 'text' as const, text: 'Old' }] };

      expect(mergeFetchedMessages([fetched], [ordinary])[0].content).toEqual(fetched.content);
    }
  });

  it('keeps captions single through task-result hydration, history refresh and later caption updates', () => {
    const { result } = renderHook(() => useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const voice = { sessionId: 'call', kind: 'spoken' as const };
    const caption = (text: string, messageId = 'spoken', entryId = 'entry') => {
      const options = { sessionId: 'call', entryId, messageId, contentItemId: entryId, voice };
      act(() => {
        result.current.registerRealtimeMessageItem('chat', 'assistant', options);
        result.current.updateStreamingAssistantContentItem('chat', { type: 'text', text, contentItemId: entryId }, options);
      });
    };
    const task: ChatMessage = { id: 'task', role: 'assistant', sequence: 2, isStreaming: false,
      voice: { sessionId: 'call', kind: 'task_result' }, content: [{ type: 'text', text: '75 degrees.' }] };

    caption('Checking.');
    act(() => result.current.setMessages(previous => new Map(previous).set('chat', [...previous.get('chat')!, task])));
    const saved: ChatMessage[] = [{ id: 'spoken', role: 'assistant', sequence: 1, voice,
      realtime: { source: { sessionId: 'call', entryId: 'entry' } },
      content: [{ type: 'text', text: 'Checking.' }] }, task];

    act(() => result.current.setMessages(previous => new Map(previous).set('chat', mergeFetchedMessages(saved, previous.get('chat')!, 2))));

    expect(result.current.messages.get('chat')?.map(row => row.id)).toEqual(['spoken', 'task']);
    caption('Checking the weather.');

    expect(result.current.messages.get('chat')).toMatchObject([
      { id: 'spoken', isStreaming: false, content: [{ type: 'text', text: 'Checking the weather.' }] }, task,
    ]);
    expect(result.current.messages.get('chat')![0].content).toHaveLength(1);
    caption('Checking the weather.', 'another-spoken', 'another-entry');

    expect(result.current.messages.get('chat')).toHaveLength(3);
  });

  it.each([false, true])('reconciles entry identities for already duplicated Live rows with saved row first: %s', (savedFirst) => {
    const source = { sessionId: 'call', entryId: 'entry' };
    const spoken: ChatMessage = { id: 'spoken', sequence: 1, role: 'assistant', realtime: { source },
      voice: { sessionId: 'call', kind: 'spoken' }, content: [{ type: 'text', text: 'Checking.' }] };
    const anonymous: ChatMessage = { ...spoken, id: undefined, sequence: undefined, isStreaming: false };
    const task: ChatMessage = { id: 'task', sequence: 2, role: 'assistant',
      voice: { sessionId: 'call', kind: 'task_result' }, content: [{ type: 'text', text: 'Checking.' }] };
    const local = savedFirst ? [spoken, anonymous, task] : [anonymous, spoken, task];

    expect(mergeFetchedMessages([spoken, task], local, 2)).toEqual([spoken, task]);
    const anotherCall: ChatMessage = { ...anonymous, realtime: { source: { ...source, sessionId: 'another-call' } } };

    expect(mergeFetchedMessages([spoken, task], [spoken, task, anotherCall], 2)).toHaveLength(3);
  });
});
const useMessagesMock = vi.fn();
const useServicesMock = vi.fn();
const useRunActivityMock = vi.fn();
const useSettingsMock = vi.fn();

vi.mock('../../hooks/useConversation', () => ({
  useConversation: () => useConversationMock(),
}));
vi.mock('../../hooks/useMessages', () => ({
  useMessages: () => useMessagesMock(),
}));

vi.mock('../../hooks/useServices', () => ({
  useServices: () => useServicesMock(),
}));

vi.mock('../../hooks/useRunActivity', () => ({
  useRunActivity: () => useRunActivityMock(),
}));

vi.mock('../../hooks/useSettings', () => ({
  useSettings: () => useSettingsMock(),
}));

// This suite owns parent-chat behavior; shared inspector behavior has its own tests.
vi.mock('../../components/Chat/Subagents/ConversationSubagents', () => ({
  ConversationSubagents: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../../components/Chat/Messages/MessageList', () => ({
  default: ({
    messages,
    pendingApproval,
    showTypingIndicator,
    onApprovalDecision,
  }: {
    messages: Array<{ role: string }>;
    pendingApproval?: { approvalRequestId: string } | null;
    showTypingIndicator?: boolean;
    onApprovalDecision?: (decision: 'approve' | 'reject') => void | Promise<void>;
  }) => (
    <div data-testid="message-list">
      {messages.length}
      {showTypingIndicator && <div className="typing-indicator" />}
      {pendingApproval && <button type="button" onClick={() => { void Promise.resolve(onApprovalDecision?.('approve')).catch(() => undefined); }}>approve</button>}
    </div>
  ),
}));

const desktopProps = vi.fn();
vi.mock('../../components/Chat/ChatWorkspaceDesktop', () => ({
  ChatWorkspaceDesktop: (props: { conversationId: string; messages: ChatMessage[]; runs: RunDto[] }) => {
    desktopProps(props);
    return <div data-testid="chat-live-workspaces" />;
  },
}));

const composerProps = vi.fn();
vi.mock('../../components/Chat/InputArea/InputArea', () => ({
  default: (props: { desktopActions?: React.ReactNode; onMessageAccepted?: () => void }) => {
    composerProps(props);
    return <div data-testid="input-area">{props.desktopActions}</div>;
  },
}));

describe('ChatPage', () => {
  it('retains explicit parent progress in live and saved content while diagnostic intermediates are hidden', () => {
    const progress = { type: 'intermediate_text' as const, contentItemId: 'subagent_update_milestone', text: 'Worker found the schema mismatch.' };
    const final = { type: 'text' as const, text: 'Verified the fix.' };

    for (const isStreaming of [true, false]) {
      const displayed = filterDisplayContent([{ role: 'assistant', isStreaming, content: [
        { type: 'intermediate_text', contentItemId: 'provider-intermediate', text: 'Diagnostic preamble.' }, progress, final,
      ] }], { showIntermediateMessages: false });
      expect(displayed[0].content).toEqual([progress, final]);
    }
  });

  it('retains image output and delayed image identity while hiding unrelated diagnostics', () => {
    const messages: ChatMessage[] = [{ role: 'assistant', content: [
      { type: 'tool_invocation', toolId: 'images', toolInvocationId: 'generate', functionName: 'generate_image', status: 'started' },
      { type: 'tool_invocation', toolId: 'images', toolInvocationId: 'edit', functionName: 'edit_image', status: 'completed' },
      { type: 'tool_invocation', toolId: 'weather', toolInvocationId: 'weather', functionName: 'weather', status: 'completed' },
      { type: 'text', text: 'Done' },
    ] }];
    const result = filterDisplayContent(messages, { showToolInvocations: false });

    expect(result[0].content).toEqual([messages[0].content[0], messages[0].content[1], messages[0].content[3]]);
  });

  it('merges approved and running history updates into the original row and ignores late conflicts', () => {
    const tool = { type: 'tool_invocation' as const, toolInvocationId: 'tool-1', contentItemId: 'content-1',
      toolId: 'email', functionName: 'send_email', status: 'requires_approval' as const,
      displayArguments: { value: { subject: 'Hello' }, redactions: [], collapsed: [] } };
    const messages: ChatMessage[] = [{ id: 'original', renderKey: 'stable', role: 'assistant', content: [tool] }];

    for (const status of ['approved', 'executing', 'approved', 'completed', 'failed'] as const) {
      messages.push({ role: 'assistant', content: [{ ...tool, displayArguments: undefined, status }] });
    }

    const displayed = filterDisplayContent(messages, { showToolInvocations: true });

    expect(displayed).toHaveLength(1);
    expect(displayed[0]).toMatchObject({ id: 'original', renderKey: 'stable', content: [{ ...tool, status: 'completed' }] });
    const stale = [{ ...messages[0], content: [{ ...tool, status: 'approved' as const }] }];
    const merged = mergeFetchedMessages(stale, displayed);

    expect(merged[0].content[0]).toMatchObject({ status: 'completed', displayArguments: tool.displayArguments });
  });

  const setupApproval = () => {
    const pendingApproval = { approvalRequestId: 'approval-1', checkpointId: 'checkpoint-1', summary: 'Approve',
      status: 'pending' as const, createdAt: '2026-09-07T00:00:00Z', gatedToolCalls: [] };
    const record = { conversationId: 'conversation-1', runId: 'run-1', createdAt: pendingApproval.createdAt,
      recoveryState: 'attached' as const, pendingApproval };
    const pendingRuns = new Map([['conversation-1', record]]);
    const setPendingRunApproval = vi.fn();
    const clearPendingRun = vi.fn();
    const runChatService = {
      approveRunApproval: vi.fn().mockResolvedValue(undefined), rejectRunApproval: vi.fn().mockResolvedValue(undefined),
      recoverRun: vi.fn(), continueRunFromRecovery: vi.fn(),
    };
    const conversation = { activeConversationId: 'conversation-1', currentConversation: null,
      markConversationActivity: vi.fn(), markConversationRead: vi.fn() };
    const messageActions = { messages: new Map(), setMessages: vi.fn(), addStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantContentItem: vi.fn(), completeStreamingAssistantMessage: vi.fn() };

    useConversationMock.mockReturnValue(conversation);
    useMessagesMock.mockReturnValue(messageActions);
    useServicesMock.mockReturnValue({ runChatService, messageService: { getMessagesByConversationId: vi.fn().mockResolvedValue([]) } });
    useRunActivityMock.mockReturnValue({ pendingRuns, setPendingRunApproval, clearPendingRun, isConversationWaiting: () => true });
    const recovery = { run: { id: 'run-1' }, finalStatus: 'running', result: null,
      snapshot: { runId: 'run-1', conversationId: 'conversation-1', status: 'running', statusDetail: 'waiting_for_approval',
        pendingApproval: null, partialMessage: null } };

    return { runChatService, pendingApproval, pendingRuns, record, conversation, messageActions, recovery, setPendingRunApproval, clearPendingRun };
  };

  it('withholds cached rows while resolving a route, after a failed lookup and after deletion', () => {
    const { conversation, messageActions } = setupApproval();
    messageActions.messages.set('conversation-1', [{ role: 'user', content: [{ type: 'text', text: 'Private' }] }]);
    const retryConversationLoad = vi.fn();
    const getPage = vi.fn();
    const getMessagesByConversationId = vi.fn();
    useServicesMock.mockReturnValue({ messageService: { getPage, getMessagesByConversationId } });
    useRunActivityMock.mockReturnValue({ pendingRuns: new Map(), isConversationWaiting: () => false });
    const page = () => <MemoryRouter initialEntries={['/conversations/conversation-1']}>
      <Routes><Route path="/conversations/:conversationId" element={<ChatPage />} /></Routes>
    </MemoryRouter>;
    const view = render(page());
    expect(view.getByTestId('message-list').textContent).toBe('0');
    expect(view.getByText('Checking access…')).toBeTruthy();
    useConversationMock.mockReturnValue({ ...conversation, retryConversationLoad });
    view.rerender(page());
    expect(view.getByTestId('message-list').textContent).toBe('0');
    fireEvent.click(view.getByRole('button', { name: 'Retry' }));
    expect(retryConversationLoad).toHaveBeenCalledTimes(1);
    useConversationMock.mockReturnValue({
      ...conversation, currentConversation: { id: 'conversation-1', messagePagingSupported: true },
      deletedConversationIds: new Set(['conversation-1']),
    });
    view.rerender(page());
    expect(view.getByTestId('message-list').textContent).toBe('0');
    expect(view.getByText('This conversation is no longer available.')).toBeTruthy();
    expect(getPage).not.toHaveBeenCalled();
    expect(getMessagesByConversationId).not.toHaveBeenCalled();
  });

  it('discards only the denied chat from the live tail cache', async () => {
    const { conversation, messageActions } = setupApproval();
    const messages = new Map([['conversation-1', []], ['conversation-2', []]]);
    messageActions.setMessages.mockImplementation(update => update(messages));
    useServicesMock.mockReturnValue({ messageService: { getPage: vi.fn().mockRejectedValue({ status: 403 }) } });
    useConversationMock.mockReturnValue({
      ...conversation, currentConversation: { id: 'conversation-1', messagePagingSupported: true },
    });
    const view = render(<ChatPage />);
    await view.findByText('Could not load messages.');
    expect(view.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(view.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
    const updated = messageActions.setMessages.mock.results[0].value;
    expect([...updated.keys()]).toEqual(['conversation-2']);
    expect(messages.size).toBe(2);
  });

  it('leaves only the source being viewed when a local send is accepted', async () => {
    const { conversation } = setupApproval();
    const onExitSource = vi.fn();
    const getPage = vi.fn().mockResolvedValue({ messages: [], atLatest: false });
    useServicesMock.mockReturnValue({ messageService: { getPage } });
    useConversationMock.mockReturnValue({
      ...conversation, currentConversation: { id: 'conversation-1', messagePagingSupported: true },
    });
    useRunActivityMock.mockReturnValue({ pendingRuns: new Map(), isConversationWaiting: () => false });
    const page = (id: string) => <MemoryRouter>
      <ChatPage search={'?messageId=' + id} onExitSource={onExitSource} />
    </MemoryRouter>;
    const view = render(page('first'));
    await waitFor(() => expect(getPage).toHaveBeenCalledTimes(1));
    const earlier = composerProps.mock.lastCall![0].onMessageAccepted;
    view.rerender(page('second'));
    await waitFor(() => expect(getPage).toHaveBeenCalledTimes(2));
    earlier();
    expect(onExitSource).not.toHaveBeenCalled();
    composerProps.mock.lastCall![0].onMessageAccepted();
    expect(onExitSource).toHaveBeenCalledTimes(1);
  });

  it('keeps the composer mounted and removes the welcome shortcuts when a chat opens', () => {
    const scenario = setupApproval();
    useConversationMock.mockReturnValue({ ...scenario.conversation, activeConversationId: null });
    const page = () => <MemoryRouter><ChatPage /></MemoryRouter>;
    const view = render(page());
    const composer = view.getByTestId('input-area');
    const shortcuts = view.getByRole('navigation', { name: 'Start with' });
    expect(Array.from(shortcuts.querySelectorAll('a'), link => link.getAttribute('href'))).toEqual([
      '/prompts', '/projects', '/knowledge', '/tasks',
    ]);
    useConversationMock.mockReturnValue(scenario.conversation);
    view.rerender(page());
    expect(view.queryByRole('navigation', { name: 'Start with' })).toBeNull();
    expect(view.getByTestId('input-area')).toBe(composer);
  });

  it('waits for a failed restore before showing the Run connection warning', () => {
    const scenario = setupApproval();
    const record = scenario.pendingRuns.get('conversation-1')!;
    const scope = { ...useRunActivityMock(), recoverPendingRun: vi.fn() };
    useRunActivityMock.mockReturnValue({ ...scope, pendingRuns: new Map([['conversation-1', { ...record, recoveryState: 'restoring' }]]) });
    const view = render(<ChatPage />);
    expect(view.queryByText('Run connection interrupted.')).toBeNull();
    useRunActivityMock.mockReturnValue({ ...scope, pendingRuns: new Map([['conversation-1', { ...record, recoveryState: 'detached' }]]) });
    view.rerender(<ChatPage />);
    expect(view.getByText('Run connection interrupted.')).toBeInTheDocument();
  });

  it('places live workspace actions in the composer using active messages and current conversation Runs', async () => {
    const scenario = setupApproval();
    const workspaceId = '11111111-1111-4111-8111-111111111111';
    const start: ChatMessage = { role: 'assistant', runId: 'run-1', isStreaming: true, content: [{
      type: 'tool_invocation', toolInvocationId: 'live-start', toolId: 'workspace_gui_run_start', functionName: 'workspace_gui_run_start', status: 'completed',
      displayResult: { value: { runId: workspaceId, status: 'running' }, redactions: [], collapsed: [] },
    }] };
    scenario.messageActions.messages.set('conversation-1', [start]);
    const run: RunDto = { id: 'run-1', conversationId: 'conversation-1', status: 'running' };
    const listConversationRuns = vi.fn().mockResolvedValue([run]);
    Object.assign(scenario.runChatService, { listConversationRuns });
    useSettingsMock.mockReturnValue({ settings: { showToolInvocations: false } });
    const view = render(<ChatPage />);
    const mount = view.container.querySelector('.chat-desktop-mount');
    expect(mount).toBeInTheDocument();
    await waitFor(() => expect(desktopProps).toHaveBeenLastCalledWith({ conversationId: 'conversation-1', messages: [start], runs: [run], mount }));
    expect(view.getByTestId('input-area')).toContainElement(view.getByTestId('chat-live-workspaces'));
    expect(view.getByTestId('chat-live-workspaces').closest('.chat-content')).toBeNull();
    scenario.conversation.activeConversationId = 'conversation-2'; view.rerender(<ChatPage />);
    expect(desktopProps).toHaveBeenLastCalledWith({ conversationId: 'conversation-2', messages: [], runs: [], mount });
  });

  it.each([true, false])('does not resubmit or reopen an old approval after recovery failure (acknowledged=%s)', async acknowledged => {
    const scenario = setupApproval();

    if (!acknowledged) scenario.runChatService.approveRunApproval.mockRejectedValue(new Error('Lost response'));

    scenario.runChatService.recoverRun.mockRejectedValue(new Error('Recovery unavailable'));
    const { getByText } = render(<ChatPage />);

    fireEvent.click(getByText('approve'));
    fireEvent.click(getByText('approve'));
    await waitFor(() => expect(scenario.runChatService.recoverRun).toHaveBeenCalledTimes(1));
    fireEvent.click(getByText('approve'));

    expect(scenario.runChatService.approveRunApproval).toHaveBeenCalledTimes(1);
    expect(scenario.setPendingRunApproval).toHaveBeenNthCalledWith(1, 'conversation-1', 'run-1', null, { expectedApprovalRequestId: 'approval-1' });
    expect(scenario.setPendingRunApproval).toHaveBeenLastCalledWith('conversation-1', 'run-1', null, { expectedApprovalRequestId: null, recoveryState: 'detached' });
    expect(scenario.setPendingRunApproval.mock.calls.every(([, , approval]) => approval === null)).toBe(true);
    expect(scenario.clearPendingRun).not.toHaveBeenCalled();
  });

  it('reenables a failed decision only after recovery confirms the same pending approval', async () => {
    const scenario = setupApproval();

    scenario.runChatService.approveRunApproval.mockRejectedValue(new Error('Lost response'));
    let finishRecovery!: (value: unknown) => void;

    scenario.runChatService.recoverRun.mockReturnValue(new Promise(resolve => { finishRecovery = resolve; }));
    const { getByText } = render(<ChatPage />);

    fireEvent.click(getByText('approve'));
    await waitFor(() => expect(scenario.runChatService.recoverRun).toHaveBeenCalledTimes(1));
    fireEvent.click(getByText('approve'));

    expect(scenario.runChatService.approveRunApproval).toHaveBeenCalledTimes(1);
    await act(async () => finishRecovery({ ...scenario.recovery, snapshot: { ...scenario.recovery.snapshot, pendingApproval: scenario.pendingApproval } }));

    expect(scenario.setPendingRunApproval).toHaveBeenLastCalledWith('conversation-1', 'run-1', scenario.pendingApproval, { expectedApprovalRequestId: null });
    fireEvent.click(getByText('approve'));

    expect(scenario.runChatService.approveRunApproval).toHaveBeenCalledTimes(2);
  });

  it('confirms authoritative pending state before retrying a lost ACK after detached recovery', async () => {
    const scenario = setupApproval();

    scenario.runChatService.approveRunApproval.mockRejectedValue(new Error('Lost response'));
    scenario.runChatService.recoverRun.mockRejectedValue(new Error('Recovery unavailable'));
    const view = render(<ChatPage />);

    fireEvent.click(view.getByText('approve'));
    await waitFor(() => expect(scenario.setPendingRunApproval).toHaveBeenCalledTimes(2));
    let confirmPending!: (value: unknown) => void;

    scenario.runChatService.recoverRun.mockReturnValueOnce(new Promise(resolve => { confirmPending = resolve; }));
    scenario.pendingRuns.set('conversation-1', { ...scenario.record, pendingApproval: { ...scenario.pendingApproval } });
    view.rerender(<ChatPage />);
    fireEvent.click(view.getByText('approve'));

    expect(scenario.runChatService.approveRunApproval).toHaveBeenCalledTimes(1);
    await act(async () => confirmPending({ ...scenario.recovery, snapshot: { ...scenario.recovery.snapshot, pendingApproval: scenario.pendingApproval } }));

    expect(scenario.runChatService.approveRunApproval).toHaveBeenCalledTimes(2);
  });

  it.each(['failed', 'running', 'different_approval', 'terminal', 'already_approved'])('does not retry a lost ACK when confirmation is %s', async state => {
    const scenario = setupApproval();

    scenario.runChatService.approveRunApproval.mockRejectedValue(new Error('Lost response'));
    scenario.runChatService.recoverRun.mockRejectedValue(new Error('Recovery unavailable'));
    const view = render(<ChatPage />);

    fireEvent.click(view.getByText('approve'));
    await waitFor(() => expect(scenario.setPendingRunApproval).toHaveBeenCalledTimes(2));

    if (state !== 'failed') {
      scenario.runChatService.recoverRun.mockResolvedValueOnce({ ...scenario.recovery, snapshot: {
        ...scenario.recovery.snapshot,
        status: state === 'terminal' ? 'completed' : 'running',
        pendingApproval: state === 'different_approval' ? { ...scenario.pendingApproval, approvalRequestId: 'approval-2' }
          : state === 'already_approved' ? { ...scenario.pendingApproval, status: 'approved' } : null,
      } });
    }

    scenario.pendingRuns.set('conversation-1', { ...scenario.record, pendingApproval: { ...scenario.pendingApproval } });
    view.rerender(<ChatPage />);
    await act(async () => fireEvent.click(view.getByText('approve')));

    expect(scenario.runChatService.recoverRun).toHaveBeenCalledTimes(2);
    expect(scenario.runChatService.approveRunApproval).toHaveBeenCalledTimes(1);
    expect(scenario.setPendingRunApproval.mock.calls.every(([, , approval]) => approval === null)).toBe(true);
  });

  it.each(['approved', 'rejected', 'expired'])('does not reenable a lost ACK when recovery returns an %s approval', async status => {
    const scenario = setupApproval();

    scenario.runChatService.approveRunApproval.mockRejectedValue(new Error('Lost response'));
    scenario.runChatService.recoverRun.mockResolvedValue({ ...scenario.recovery, snapshot: {
      ...scenario.recovery.snapshot, pendingApproval: { ...scenario.pendingApproval, status },
    } });
    scenario.runChatService.continueRunFromRecovery.mockResolvedValue({ finalStatus: 'completed', content: [], result: null });
    const view = render(<ChatPage />);

    await act(async () => fireEvent.click(view.getByText('approve')));
    fireEvent.click(view.getByText('approve'));

    expect(scenario.runChatService.approveRunApproval).toHaveBeenCalledTimes(1);
    expect(scenario.setPendingRunApproval.mock.calls.every(([, , approval]) => approval === null)).toBe(true);
  });

  it.each(['navigate', 'logout', 'unmount'])('ignores an acknowledgment after %s', async action => {
    const scenario = setupApproval();
    let acknowledge!: () => void;

    scenario.runChatService.approveRunApproval.mockReturnValue(new Promise<void>(resolve => { acknowledge = resolve; }));
    const view = render(<ChatPage />);

    fireEvent.click(view.getByText('approve'));

    if (action === 'unmount') view.unmount();
    else {
      if (action === 'logout') scenario.pendingRuns.clear();
      else scenario.conversation.activeConversationId = 'conversation-2';
      view.rerender(<ChatPage />);
    }

    await act(async () => acknowledge());

    expect(scenario.runChatService.recoverRun).not.toHaveBeenCalled();
    expect(scenario.messageActions.addStreamingAssistantMessage).not.toHaveBeenCalled();
    expect(scenario.setPendingRunApproval).toHaveBeenCalledTimes(1);
  });

  it('does not let an old navigation callback release a newer submission lock', async () => {
    const scenario = setupApproval();
    let acknowledgeOld!: () => void;

    scenario.runChatService.approveRunApproval.mockReturnValueOnce(new Promise<void>(resolve => { acknowledgeOld = resolve; }))
      .mockReturnValue(new Promise<void>(() => undefined));
    const view = render(<ChatPage />);

    fireEvent.click(view.getByText('approve'));
    scenario.conversation.activeConversationId = 'conversation-2';
    view.rerender(<ChatPage />);
    scenario.conversation.activeConversationId = 'conversation-1';
    view.rerender(<ChatPage />);
    fireEvent.click(view.getByText('approve'));
    await act(async () => acknowledgeOld());
    fireEvent.click(view.getByText('approve'));

    expect(scenario.runChatService.approveRunApproval).toHaveBeenCalledTimes(2);
    expect(scenario.runChatService.recoverRun).not.toHaveBeenCalled();
  });

  it('ignores continuation callbacks after navigation and passes cancellation to recovery and streaming', async () => {
    const scenario = setupApproval();

    scenario.runChatService.recoverRun.mockResolvedValue(scenario.recovery);
    let finishStream!: (value: unknown) => void;

    scenario.runChatService.continueRunFromRecovery.mockReturnValue(new Promise(resolve => { finishStream = resolve; }));
    const view = render(<ChatPage />);

    fireEvent.click(view.getByText('approve'));
    await waitFor(() => expect(scenario.runChatService.continueRunFromRecovery).toHaveBeenCalledTimes(1));
    const [, handlers, options] = scenario.runChatService.continueRunFromRecovery.mock.calls[0];

    scenario.conversation.activeConversationId = 'conversation-2';
    view.rerender(<ChatPage />);
    await act(async () => {
      await handlers.onToolInvocationUpdated({ type: 'tool_invocation', status: 'executing' });
      await handlers.onApprovalRequired({ ...scenario.pendingApproval, approvalRequestId: 'approval-2' });
      await handlers.onMessageCompleted({ message: { content: [{ type: 'text', text: 'Late' }] } });
      finishStream({ finalStatus: 'completed', content: [] });
    });

    expect(options.signal.aborted).toBe(true);
    expect(scenario.messageActions.updateStreamingAssistantContentItem).not.toHaveBeenCalled();
    expect(scenario.messageActions.completeStreamingAssistantMessage).not.toHaveBeenCalled();
    expect(scenario.setPendingRunApproval).toHaveBeenCalledTimes(1);
    expect(scenario.clearPendingRun).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsMock.mockReturnValue({
      settings: { showIntermediateMessages: false },
    });
  });

  afterEach(() => {
    useConversationMock.mockReset();
    useMessagesMock.mockReset();
    useServicesMock.mockReset();
    useRunActivityMock.mockReset();
    useSettingsMock.mockReset();
  });

  it('still fetches persisted history when only a recovery preview is present', async () => {
    const setMessages = vi.fn();
    const markConversationRead = vi.fn();
    const getMessagesByConversationId = vi.fn().mockResolvedValue([
      {
        id: 'message-1',
        sequence: 3,
        role: 'user',
        content: [{ type: 'text', text: 'hi' }],
      },
    ]);

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 3, hasUnread: true },
      markConversationActivity: vi.fn(),
      markConversationRead,
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [{ role: 'assistant', content: [{ type: 'text', text: 'Partial' }], isStreaming: true }]],
      ]),
      setMessages,
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId,
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map([
        ['conversation-1', {
          conversationId: 'conversation-1',
          runId: 'run-1',
          createdAt: '2026-05-07T00:00:00.000Z',
          recoveryState: 'attached',
          pendingApproval: null,
        }],
      ]),
      isConversationWaiting: () => true,
    });

    render(<ChatPage />);

    await waitFor(() => {
      expect(getMessagesByConversationId).toHaveBeenCalledWith('conversation-1', { includeIntermediate: true });
    });

    expect(setMessages).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(markConversationRead).toHaveBeenCalledWith('conversation-1', 3);
    });
  });

  it('hides the typing indicator once streaming text is visible', () => {
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 1, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [{ role: 'assistant', content: [{ type: 'text', text: 'Partial' }], isStreaming: true }]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn().mockResolvedValue([]),
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => true,
    });

    const { container } = render(<ChatPage />);

    expect(container.querySelector('.typing-indicator')).toBeNull();
  });

  it('hides the typing indicator once streaming reasoning content is visible', () => {
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 1, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [{ role: 'assistant', content: [{ type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Thinking through it.' }], isStreaming: true }]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn().mockResolvedValue([]),
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => true,
    });

    const { container } = render(<ChatPage />);

    expect(container.querySelector('.typing-indicator')).toBeNull();
  });

  it('hides the typing indicator once a streaming tool card is visible', () => {
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 1, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [{
          role: 'assistant',
          content: [{ type: 'tool_invocation', toolInvocationId: 'tool-1', contentItemId: 'tool-content-1', toolId: 'weather', functionName: 'get_current_weather', status: 'started' }],
          isStreaming: true,
        }]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn().mockResolvedValue([]),
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => true,
    });

    const { container } = render(<ChatPage />);

    expect(container.querySelector('.typing-indicator')).toBeNull();
  });

  it('hides the typing indicator once visible streaming intermediate text is shown', () => {
    useSettingsMock.mockReturnValue({
      settings: { showIntermediateMessages: true },
    });
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 1, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [{ role: 'assistant', content: [{ type: 'intermediate_text', contentItemId: 'gaia_intermediate_1', text: 'Checking tools.' }], isStreaming: true }]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn().mockResolvedValue([]),
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => true,
    });

    const { container } = render(<ChatPage />);

    expect(container.querySelector('.typing-indicator')).toBeNull();
  });

  it('does not show a typing indicator for a detached recovered run before preview hydration', () => {
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 1, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [{ role: 'user', content: [{ type: 'text', text: 'Tell me a story' }], sequence: 1 }]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn().mockResolvedValue([]),
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map([
        ['conversation-1', {
          conversationId: 'conversation-1',
          runId: 'run-1',
          createdAt: '2026-05-07T00:00:00.000Z',
          recoveryState: 'detached',
          pendingApproval: null,
        }],
      ]),
      isConversationWaiting: () => true,
    });

    const { container } = render(<ChatPage />);

    expect(container.querySelector('.typing-indicator')).toBeNull();
  });

  it('does not show the normal typing indicator while a pending run is cancelling', () => {
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 1, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [{ role: 'user', content: [{ type: 'text', text: 'stop' }], sequence: 1 }]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn().mockResolvedValue([]),
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map([
        ['conversation-1', {
          conversationId: 'conversation-1',
          runId: 'run-1',
          createdAt: '2026-05-07T00:00:00.000Z',
          recoveryState: 'attached',
          statusDetail: 'cancelling',
          pendingApproval: null,
        }],
      ]),
      isConversationWaiting: () => true,
    });

    const { container } = render(<ChatPage />);

    expect(container.querySelector('.typing-indicator')).toBeNull();
  });

  it('does not render a detached pending approval before recovery preview hydration', () => {
    const pendingApproval = {
      approvalRequestId: 'approval-1',
      checkpointId: 'checkpoint-1',
      summary: 'Approve tool call',
      gatedToolCalls: [
        {
          providerCallId: 'call-1',
          toolName: 'approval_required_calculator',
          summary: 'Approve calculator execution',
        },
      ],
      completedToolCalls: [],
    };

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 1, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map(),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn().mockResolvedValue([]),
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map([
        ['conversation-1', {
          conversationId: 'conversation-1',
          runId: 'run-1',
          createdAt: '2026-05-07T00:00:00.000Z',
          recoveryState: 'detached',
          pendingApproval,
        }],
      ]),
      isConversationWaiting: () => true,
    });

    const { queryByText } = render(<ChatPage />);

    expect(queryByText('approve')).toBeNull();
  });

  it('renders an attached pending approval after recovery preview hydration', () => {
    const pendingApproval = {
      approvalRequestId: 'approval-1',
      checkpointId: 'checkpoint-1',
      summary: 'Approve tool call',
      gatedToolCalls: [
        {
          providerCallId: 'call-1',
          toolName: 'approval_required_calculator',
          summary: 'Approve calculator execution',
        },
      ],
      completedToolCalls: [],
    };

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 1, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [
          { role: 'user', content: [{ type: 'text', text: 'run the tool' }], sequence: 1 },
          { role: 'assistant', content: [{ type: 'text', text: 'Need approval' }], isStreaming: true },
        ]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn().mockResolvedValue([]),
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map([
        ['conversation-1', {
          conversationId: 'conversation-1',
          runId: 'run-1',
          createdAt: '2026-05-07T00:00:00.000Z',
          recoveryState: 'attached',
          pendingApproval,
        }],
      ]),
      isConversationWaiting: () => true,
    });

    const { getByText } = render(<ChatPage />);

    expect(getByText('approve')).toBeInTheDocument();
  });

  it('hides the typing indicator once a completed assistant response exists for the latest user message', () => {
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 2, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [
          { role: 'user', content: [{ type: 'text', text: 'run the tool' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], isStreaming: false },
        ]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn().mockResolvedValue([]),
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => true,
    });

    const { container } = render(<ChatPage />);

    expect(container.querySelector('.typing-indicator')).toBeNull();
  });

  it('keeps the typing indicator visible while approval continuation is waiting for final output', () => {
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 2, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [
          { role: 'user', content: [{ type: 'text', text: 'call the tool again' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'Safe context gathered.' }], isStreaming: false },
          { role: 'assistant', content: [{ type: 'text', text: '' }], isStreaming: true },
        ]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn().mockResolvedValue([]),
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => true,
    });

    const { container } = render(<ChatPage />);

    expect(container.querySelector('.typing-indicator')).not.toBeNull();
  });

  it('adopts canonical approval result metadata after provisional message completion', async () => {
    const webSources = { version: 1, entries: [] };
    const pendingApproval = {
      approvalRequestId: 'approval-1',
      checkpointId: 'checkpoint-1',
      summary: 'Approve tool call',
      gatedToolCalls: [
        {
          providerCallId: 'call-1',
          toolName: 'approval_required_calculator',
          summary: 'Approve calculator execution',
        },
      ],
      completedToolCalls: [],
    };
    const markConversationActivity = vi.fn();
    const completeStreamingAssistantMessage = vi.fn();
    const addStreamingAssistantMessage = vi.fn();
    const updateStreamingAssistantMessage = vi.fn();
    const updateStreamingAssistantContentItem = vi.fn();
    const updateStreamingAssistantReasoning = vi.fn();
    const setPendingRunApproval = vi.fn();
    const clearPendingRun = vi.fn();
    const approveRunApproval = vi.fn().mockResolvedValue(undefined);
    const recoverRun = vi.fn().mockResolvedValue({
      finalStatus: 'running',
      run: { id: 'run-1', resultMessageId: null },
      snapshot: {
        runId: 'run-1',
        conversationId: 'conversation-1',
        status: 'running',
        statusDetail: 'waiting_for_approval',
        resultMessageId: null,
        partialMessage: {
          messageId: null,
          contentItems: [],
        },
      },
      result: null,
    });
    const continueRunFromRecovery = vi.fn().mockImplementation(async (_snapshot, handlers) => {
      await handlers.onMessageCompleted?.({
        message: {
          content: [{ type: 'text', text: 'Approved result from stream.' }],
        },
      });

      return {
        finalStatus: 'completed',
        content: [{ type: 'text', text: 'Approved result from /result.' }],
        resultMessageId: 'assistant-message-62',
        result: {
          message: {
            id: 'assistant-message-62',
            sequence: 62,
            webSources,
            content: [{ type: 'text', text: 'Approved result from /result.' }],
          },
        },
      };
    });

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 61, hasUnread: false },
      markConversationActivity,
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [
          { id: 'user-message-61', sequence: 61, role: 'user', content: [{ type: 'text', text: 'run approval tool' }] },
          { role: 'assistant', content: [{ type: 'text', text: '' }], isStreaming: true },
        ]],
      ]),
      setMessages: vi.fn(),
      addStreamingAssistantMessage,
      updateStreamingAssistantMessage,
      updateStreamingAssistantContentItem,
      updateStreamingAssistantReasoning,
      completeStreamingAssistantMessage,
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn().mockResolvedValue([]),
      },
      runChatService: {
        approveRunApproval,
        rejectRunApproval: vi.fn(),
        recoverRun,
        continueRunFromRecovery,
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map([
        ['conversation-1', {
          conversationId: 'conversation-1',
          runId: 'run-1',
          createdAt: '2026-05-04T00:00:00.000Z',
          recoveryState: 'attached',
          pendingApproval,
        }],
      ]),
      setPendingRunApproval,
      clearPendingRun,
      isConversationWaiting: () => true,
    });

    const { getByText } = render(<ChatPage />);

    fireEvent.click(getByText('approve'));

    await waitFor(() => {
      expect(clearPendingRun).toHaveBeenCalledWith('conversation-1', { runId: 'run-1', expectedApprovalRequestId: null });
    });

    expect(approveRunApproval).toHaveBeenCalledWith('run-1', 'approval-1');
    expect(completeStreamingAssistantMessage).toHaveBeenCalledTimes(2);
    expect(completeStreamingAssistantMessage).toHaveBeenLastCalledWith(
      [{ type: 'text', text: 'Approved result from /result.' }],
      'conversation-1',
      { messageId: 'assistant-message-62', runId: 'run-1', sequence: 62, webSources },
    );
    expect(markConversationActivity).toHaveBeenCalledWith('conversation-1', 'assistant_message', undefined, 62);
  });

  it('finalizes immediately when approval recovery is already terminal', async () => {
    const pendingApproval = {
      approvalRequestId: 'approval-1',
      checkpointId: 'checkpoint-1',
      summary: 'Approve calculator execution',
      gatedToolCalls: [{
        providerCallId: 'call-1',
        toolName: 'approval_required_calculator',
        summary: 'Approve calculator execution',
      }],
      completedToolCalls: [],
    };
    const completeStreamingAssistantMessage = vi.fn();
    const markConversationActivity = vi.fn();
    const clearPendingRun = vi.fn();
    const continueRunFromRecovery = vi.fn();
    const recoverRun = vi.fn().mockResolvedValue({
      finalStatus: 'completed',
      run: {
        id: 'run-1',
        resultMessageId: 'assistant-message-62',
      },
      snapshot: {
        runId: 'run-1',
        conversationId: 'conversation-1',
        status: 'completed',
        latestSequence: 12,
        resultMessageId: 'assistant-message-62',
        partialMessage: {
          messageId: 'assistant-message-62',
          contentItems: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Approved result.' }],
        },
      },
      result: {
        runId: 'run-1',
        status: 'completed',
        message: {
          id: 'assistant-message-62',
          sequence: 62,
          content: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Approved result.' }],
        },
      },
    });

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 61, hasUnread: false },
      markConversationActivity,
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([['conversation-1', [
        { id: 'user-message-61', role: 'user', content: [{ type: 'text', text: 'run approval tool' }] },
        { role: 'assistant', content: [{ type: 'text', text: '' }], isStreaming: true },
      ]]]),
      setMessages: vi.fn(),
      addStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantContentItem: vi.fn(),
      updateStreamingAssistantReasoning: vi.fn(),
      completeStreamingAssistantMessage,
      discardStreamingAssistantMessage: vi.fn(),
      addRunFailure: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: { getMessagesByConversationId: vi.fn().mockResolvedValue([]) },
      runChatService: {
        approveRunApproval: vi.fn().mockResolvedValue(undefined),
        rejectRunApproval: vi.fn(),
        recoverRun,
        continueRunFromRecovery,
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map([['conversation-1', {
        conversationId: 'conversation-1',
        runId: 'run-1',
        createdAt: '2026-08-20T00:00:00.000Z',
        recoveryState: 'attached',
        pendingApproval,
      }]]),
      setPendingRunApproval: vi.fn(),
      clearPendingRun,
      isConversationWaiting: () => true,
    });

    const { getByText } = render(<ChatPage />);

    fireEvent.click(getByText('approve'));

    await waitFor(() => {
      expect(clearPendingRun).toHaveBeenCalledWith('conversation-1', { runId: 'run-1', expectedApprovalRequestId: null });
    });

    expect(continueRunFromRecovery).not.toHaveBeenCalled();
    expect(completeStreamingAssistantMessage).toHaveBeenCalledWith(
      [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Approved result.' }],
      'conversation-1',
      { messageId: 'assistant-message-62', runId: 'run-1', sequence: 62 },
    );
    expect(markConversationActivity).toHaveBeenCalledWith(
      'conversation-1',
      'assistant_message',
      undefined,
      62,
    );
  });

  it.each([{ imageOnly: false, hiddenOnly: false }, { imageOnly: true, hiddenOnly: false }, { imageOnly: true, hiddenOnly: true },
    { imageOnly: true, hiddenOnly: false, cancelled: true }, { imageOnly: true, hiddenOnly: true, cancelled: true }])('preserves terminal approval output including text-free images (%j)', async ({ imageOnly, hiddenOnly, cancelled = false }) => {
    useSettingsMock.mockReturnValue({ settings: { streamingEnabled: true, showToolInvocations: false } });
    const discardStreamingAssistantMessage = vi.fn();
    const imageContent = [{ type: 'tool_invocation', toolInvocationId: 'image-tool', toolId: 'images',
      functionName: hiddenOnly ? 'lookup' : 'edit_image', status: 'completed', displayResult: { value: { images: [{ type: 'image', mediaId: 'saved-image' }] } } }];
    const pendingApproval = {
      approvalRequestId: 'approval-1',
      checkpointId: 'checkpoint-1',
      summary: 'Approve tool call',
      gatedToolCalls: [{ providerCallId: 'call-1', toolName: 'calculator', summary: 'Approve calculator' }],
      completedToolCalls: [],
    };
    const completeStreamingAssistantMessage = vi.fn();
    const markRunAssistantMessageIncomplete = vi.fn();
    const addRunFailure = vi.fn();
    const clearPendingRun = vi.fn();
    const recoverRun = vi.fn().mockResolvedValue({
      finalStatus: 'running',
      run: { id: 'run-1', resultMessageId: null },
      snapshot: {
        runId: 'run-1',
        conversationId: 'conversation-1',
        status: 'running',
        statusDetail: 'waiting_for_approval',
        resultMessageId: null,
        partialMessage: { messageId: null, contentItems: [] },
      },
      result: null,
    });
    const continueRunFromRecovery = vi.fn().mockImplementation(async (_snapshot, handlers) => {
      if (hiddenOnly) await handlers.onMessageCompleted?.({ message: { id: 'hidden', content: imageContent } });

      if (!imageOnly) await handlers.onMessageCompleted?.({
        message: {
          id: 'assistant-message-62',
          content: [{ type: 'text', text: 'Partial approved output.' }],
        },
      });

      return {
        runId: 'run-1',
        conversationId: 'conversation-1',
        finalStatus: cancelled ? 'cancelled' : 'failed',
        content: imageOnly ? imageContent : [],
        text: imageOnly ? '' : 'Partial approved output.',
        resultMessageId: 'assistant-message-62',
        result: null,
        terminalPayload: {
          error: 'The provider timed out before completing the response.',
          code: 'provider_timeout',
          retryable: true,
        },
      };
    });

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 61, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([['conversation-1', [
        { id: 'user-message-61', role: 'user', content: [{ type: 'text', text: 'run approval tool' }] },
        { role: 'assistant', content: [{ type: 'text', text: '' }], isStreaming: true },
      ]]]),
      setMessages: vi.fn(),
      addStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantMessage: vi.fn(),
      updateStreamingAssistantContentItem: vi.fn(),
      updateStreamingAssistantReasoning: vi.fn(),
      completeStreamingAssistantMessage,
      markRunAssistantMessageIncomplete,
      addRunFailure,
      discardStreamingAssistantMessage,
    });
    useServicesMock.mockReturnValue({
      messageService: { getMessagesByConversationId: vi.fn().mockResolvedValue([]) },
      runChatService: {
        approveRunApproval: vi.fn().mockResolvedValue(undefined),
        rejectRunApproval: vi.fn(),
        recoverRun,
        continueRunFromRecovery,
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map([['conversation-1', {
        conversationId: 'conversation-1',
        runId: 'run-1',
        createdAt: '2026-05-04T00:00:00.000Z',
        recoveryState: 'attached',
        pendingApproval,
      }]]),
      setPendingRunApproval: vi.fn(),
      clearPendingRun,
      isConversationWaiting: () => true,
    });

    const { getByText } = render(<ChatPage />);

    fireEvent.click(getByText('approve'));

    await waitFor(() => {
      expect(clearPendingRun).toHaveBeenCalledWith('conversation-1', { runId: 'run-1', expectedApprovalRequestId: null });
    });

    expect(completeStreamingAssistantMessage).toHaveBeenCalledTimes(hiddenOnly ? 0 : 1);

    if (hiddenOnly) {
      expect(discardStreamingAssistantMessage).toHaveBeenCalledWith('conversation-1');
    } else if (imageOnly) {
      expect(completeStreamingAssistantMessage).toHaveBeenCalledWith(imageContent, 'conversation-1',
        expect.objectContaining({ messageId: 'assistant-message-62', ...(cancelled ? {} : { isIncomplete: true }) }));
    } else {
      expect(markRunAssistantMessageIncomplete).toHaveBeenCalledWith('conversation-1', 'run-1', 'assistant-message-62');
    }

    if (cancelled) expect(addRunFailure).not.toHaveBeenCalled();
    else expect(addRunFailure).toHaveBeenCalledWith(
      'conversation-1',
      expect.objectContaining({ runId: 'run-1', code: 'provider_timeout', retryable: true }),
    );
  });

  it('marks an already loaded active conversation as read using the latest persisted sequence', async () => {
    const markConversationRead = vi.fn();

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 4, hasUnread: true },
      markConversationActivity: vi.fn(),
      markConversationRead,
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [
          { id: 'message-1', sequence: 4, role: 'user', content: [{ type: 'text', text: 'hi' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'Partial' }], isStreaming: true },
        ]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn(),
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => true,
    });

    render(<ChatPage />);

    await waitFor(() => {
      expect(markConversationRead).toHaveBeenCalledWith('conversation-1', 4);
    });

    expect(markConversationRead).toHaveBeenCalledTimes(1);
  });

  it('marks the active conversation as read using the newest known sequence from conversation metadata', async () => {
    const markConversationRead = vi.fn();

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 5, hasUnread: true },
      markConversationActivity: vi.fn(),
      markConversationRead,
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [
          { id: 'message-1', sequence: 4, role: 'user', content: [{ type: 'text', text: 'hi' }] },
        ]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn(),
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => false,
    });

    render(<ChatPage />);

    await waitFor(() => {
      expect(markConversationRead).toHaveBeenCalledWith('conversation-1', 5);
    });
  });

  it('refetches persisted messages when conversation metadata advances beyond the loaded thread', async () => {
    const setMessages = vi.fn();
    const markConversationRead = vi.fn();
    const getMessagesByConversationId = vi.fn().mockResolvedValue([
      { id: 'message-1', sequence: 4, role: 'user', content: [{ type: 'text', text: 'hi' }] },
      { id: 'message-2', sequence: 5, role: 'assistant', content: [{ type: 'text', text: 'scheduled update' }] },
    ]);

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 5, hasUnread: true },
      markConversationActivity: vi.fn(),
      markConversationRead,
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [
          { id: 'message-1', sequence: 4, role: 'user', content: [{ type: 'text', text: 'hi' }] },
        ]],
      ]),
      setMessages,
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId,
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => false,
    });

    render(<ChatPage />);

    await waitFor(() => {
      expect(getMessagesByConversationId).toHaveBeenCalledWith('conversation-1', { includeIntermediate: true });
    });

    expect(setMessages).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(markConversationRead).toHaveBeenCalledWith('conversation-1', 5);
    });
  });

  it('refetches again when an already-loaded conversation later falls behind server metadata', async () => {
    const setMessages = vi.fn();
    const markConversationRead = vi.fn();
    const getMessagesByConversationId = vi.fn()
      .mockResolvedValueOnce([
        { id: 'message-1', sequence: 4, role: 'user', content: [{ type: 'text', text: 'hi' }] },
      ])
      .mockResolvedValueOnce([
        { id: 'message-1', sequence: 4, role: 'user', content: [{ type: 'text', text: 'hi' }] },
        { id: 'message-2', sequence: 5, role: 'assistant', content: [{ type: 'text', text: 'scheduled update' }] },
      ]);

    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId,
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => false,
    });

    const messagesMap = new Map<string, any[]>([
      ['conversation-1', []],
    ]);

    const conversationState = {
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 4, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead,
      isConversationActive: (id: string) => id === 'conversation-1',
    };

    useConversationMock.mockImplementation(() => conversationState);
    useMessagesMock.mockImplementation(() => ({
      messages: messagesMap,
      setMessages,
    }));

    const { rerender } = render(<ChatPage />);

    await waitFor(() => {
      expect(getMessagesByConversationId).toHaveBeenCalledTimes(1);
    });

    messagesMap.set('conversation-1', [
      { id: 'message-1', sequence: 4, role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ]);
    conversationState.currentConversation = { id: 'conversation-1', latestMessageSequence: 5, hasUnread: true };

    rerender(<ChatPage />);

    await waitFor(() => {
      expect(getMessagesByConversationId).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(markConversationRead).toHaveBeenCalledWith('conversation-1', 5);
    });
  });

  it('does not refetch intermediate history on local streaming message updates after the mode has loaded', async () => {
    const setMessages = vi.fn();
    const getMessagesByConversationId = vi.fn().mockResolvedValue([
      { id: 'message-1', sequence: 1, role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ]);
    const messagesMap = new Map<string, any[]>([
      ['conversation-1', []],
    ]);

    useSettingsMock.mockReturnValue({
      settings: { showIntermediateMessages: true },
    });
    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 1, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockImplementation(() => ({
      messages: messagesMap,
      setMessages,
    }));
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId,
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => true,
    });

    const { rerender } = render(<ChatPage />);

    await waitFor(() => {
      expect(getMessagesByConversationId).toHaveBeenCalledTimes(1);
    });

    expect(getMessagesByConversationId).toHaveBeenCalledWith('conversation-1', { includeIntermediate: true });

    messagesMap.set('conversation-1', [
      { id: 'message-1', sequence: 1, role: 'user', content: [{ type: 'text', text: 'hi' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'streaming' }], isStreaming: true },
    ]);

    rerender(<ChatPage />);

    await waitFor(() => {
      expect(getMessagesByConversationId).toHaveBeenCalledTimes(1);
    });
  });

  it('does not refetch persisted history while a local run is active for the conversation', async () => {
    const getMessagesByConversationId = vi.fn();

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 10, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [
          { role: 'user', content: [{ type: 'text', text: 'first turn' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'partial' }], isStreaming: true },
        ]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId,
      },
    });
    useRunActivityMock.mockReturnValue({
      pendingRuns: new Map([
        ['conversation-1', { runId: 'run-1' }],
      ]),
      isConversationWaiting: () => true,
    });

    render(<ChatPage />);

    await waitFor(() => {
      expect(getMessagesByConversationId).not.toHaveBeenCalled();
    });
  });

  it('keeps optimistic local user messages when an empty history response resolves later', async () => {
    const setMessages = vi.fn();
    const getMessagesByConversationId = vi.fn().mockResolvedValue([]);

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: undefined, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([['conversation-1', []]]),
      setMessages,
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId,
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => true,
    });

    render(<ChatPage />);

    await waitFor(() => {
      expect(setMessages).toHaveBeenCalledTimes(1);
    });

    const mergeCallback = setMessages.mock.calls[0][0];
    const optimisticUserMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'first turn' }],
    };

    const mergedMessages = mergeCallback(new Map([
      ['conversation-1', [optimisticUserMessage]],
    ]));

    expect(mergedMessages.get('conversation-1')).toEqual([optimisticUserMessage]);
  });

  it('deduplicates optimistic user messages against equivalent persisted content', async () => {
    const setMessages = vi.fn();
    const persistedUserMessage = {
      id: 'message-1',
      sequence: 5,
      role: 'user',
      content: 'first turn',
    };
    const getMessagesByConversationId = vi.fn().mockResolvedValue([persistedUserMessage]);

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 5, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([['conversation-1', []]]),
      setMessages,
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId,
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => true,
    });

    render(<ChatPage />);

    await waitFor(() => {
      expect(setMessages).toHaveBeenCalledTimes(1);
    });

    const mergeCallback = setMessages.mock.calls[0][0];
    const optimisticUserMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'first turn' }],
    };

    const mergedMessages = mergeCallback(new Map([
      ['conversation-1', [optimisticUserMessage]],
    ]));

    expect(mergedMessages.get('conversation-1')).toEqual([persistedUserMessage]);
  });

  it('keeps an optimistic user turn in place when fetched history only has the final assistant so far', async () => {
    const setMessages = vi.fn();
    const persistedAssistantMessage = {
      id: 'assistant-message-1',
      sequence: 9,
      role: 'assistant',
      content: [{ type: 'text', text: 'done' }],
    };
    const getMessagesByConversationId = vi.fn().mockResolvedValue([persistedAssistantMessage]);

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 9, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([['conversation-1', []]]),
      setMessages,
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId,
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => false,
    });

    render(<ChatPage />);

    await waitFor(() => {
      expect(setMessages).toHaveBeenCalledTimes(1);
    });

    const mergeCallback = setMessages.mock.calls[0][0];
    const optimisticUserMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'again' }],
    };
    const localStreamingAssistant = {
      role: 'assistant',
      content: [{ type: 'text', text: 'done' }],
      isStreaming: true,
    };

    const mergedMessages = mergeCallback(new Map([
      ['conversation-1', [optimisticUserMessage, localStreamingAssistant]],
    ]));

    expect(mergedMessages.get('conversation-1')).toEqual([
      optimisticUserMessage,
      persistedAssistantMessage,
    ]);
  });

  it('restores fetched user ordering when local state only has the matching assistant response', async () => {
    const setMessages = vi.fn();
    const persistedUserMessage = {
      id: 'user-message-1',
      sequence: 33,
      role: 'user',
      content: [{ type: 'text', text: 'again' }],
    };
    const persistedAssistantMessage = {
      id: 'assistant-message-1',
      sequence: 34,
      role: 'assistant',
      content: [
        { type: 'tool_invocation', toolInvocationId: 'tool-1', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'requires_approval' },
        { type: 'text', text: 'Called the approval tools again.' },
      ],
    };
    const getMessagesByConversationId = vi.fn().mockResolvedValue([persistedUserMessage, persistedAssistantMessage]);

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 34, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([['conversation-1', []]]),
      setMessages,
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId,
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => false,
    });

    render(<ChatPage />);

    await waitFor(() => {
      expect(setMessages).toHaveBeenCalledTimes(1);
    });

    const mergeCallback = setMessages.mock.calls[0][0];
    const localAssistantMessage = {
      role: 'assistant',
      content: persistedAssistantMessage.content,
    };

    const mergedMessages = mergeCallback(new Map([
      ['conversation-1', [localAssistantMessage]],
    ]));

    expect(mergedMessages.get('conversation-1')).toEqual([
      persistedUserMessage,
      persistedAssistantMessage,
    ]);
  });

  it('keeps repeated persisted user turns with identical text when refreshing history', async () => {
    const setMessages = vi.fn();
    const persistedMessages = [
      {
        id: 'user-message-25',
        sequence: 25,
        role: 'user',
        content: [{ type: 'text', text: 'again' }],
      },
      {
        id: 'assistant-message-26',
        sequence: 26,
        role: 'assistant',
        content: [{ type: 'text', text: 'Called the approval tools again.' }],
      },
      {
        id: 'user-message-27',
        sequence: 27,
        role: 'user',
        content: [{ type: 'text', text: 'again' }],
      },
      {
        id: 'assistant-message-28',
        sequence: 28,
        role: 'assistant',
        content: [{ type: 'text', text: 'Called the approval tools again.' }],
      },
      {
        id: 'user-message-29',
        sequence: 29,
        role: 'user',
        content: [{ type: 'text', text: 'again' }],
      },
    ];
    const getMessagesByConversationId = vi.fn().mockResolvedValue(persistedMessages);

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 29, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([['conversation-1', []]]),
      setMessages,
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId,
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => false,
    });

    render(<ChatPage />);

    await waitFor(() => {
      expect(setMessages).toHaveBeenCalledTimes(1);
    });

    const mergeCallback = setMessages.mock.calls[0][0];
    const mergedMessages = mergeCallback(new Map([
      ['conversation-1', [persistedMessages[0], persistedMessages[1]]],
    ]));

    expect(mergedMessages.get('conversation-1')).toEqual(persistedMessages);
  });

  it('does not duplicate an earlier user turn when the second turn refreshes canonical history', () => {
    const persistedMessages: ChatMessage[] = [
      {
        id: 'user-message-1',
        sequence: 1,
        role: 'user',
        content: [{ type: 'text', text: 'hiiii' }],
      },
      {
        id: 'assistant-message-2',
        sequence: 2,
        role: 'assistant',
        content: [{ type: 'text', text: 'Hi! How can I help?' }],
      },
      {
        id: 'user-message-3',
        sequence: 3,
        role: 'user',
        content: [{ type: 'text', text: 'how ruu' }],
      },
      {
        id: 'assistant-message-4',
        sequence: 4,
        role: 'assistant',
        content: [{ type: 'text', text: 'I am doing well.' }],
      },
    ];
    const localMessages: ChatMessage[] = [
      { ...persistedMessages[0] },
      { ...persistedMessages[1] },
      { ...persistedMessages[2] },
      { ...persistedMessages[3] },
    ];

    expect(mergeFetchedMessages(persistedMessages, localMessages, 4)).toEqual(persistedMessages);
  });

  it('deduplicates local optimistic realtime user messages when refreshed history contains the same realtime timeline metadata', () => {
    const persistedMessages: ChatMessage[] = [
      {
        id: 'user-message-36',
        sequence: 36,
        role: 'user',
        content: [{ type: 'text', text: 'Hey, howdy-do.' }],
        realtime: {
          source: {
            sessionId: 'rt1',
            timelineItemId: 'item_user_1',
            turnId: 'interaction-1',
          },
        },
      },
      {
        id: 'assistant-message-37',
        sequence: 37,
        role: 'assistant',
        content: [{ type: 'text', text: 'GAIA’s doing well, thanks for asking. How are you doing today?' }],
        realtime: {
          source: {
            sessionId: 'rt1',
            timelineItemId: 'item_assistant_1',
            turnId: 'interaction-1',
          },
        },
      },
    ];

    const localMessages: ChatMessage[] = [
      {
        role: 'user',
        content: [{ type: 'text', text: 'Hey, howdy-do.' }],
        realtime: {
          source: {
            sessionId: 'rt1',
            timelineItemId: 'item_user_1',
            turnId: 'interaction-1',
          },
        },
      },
    ];

    const mergedMessages = mergeFetchedMessages(persistedMessages, localMessages, 37);

    expect(mergedMessages).toEqual(persistedMessages);
  });

  it('keeps the latest optimistic user at the end when a stale history response has an older identical turn', async () => {
    const setMessages = vi.fn();
    const stalePersistedMessages = [
      {
        id: 'user-message-27',
        sequence: 27,
        role: 'user',
        content: [{ type: 'text', text: 'again' }],
      },
      {
        id: 'assistant-message-28',
        sequence: 28,
        role: 'assistant',
        content: [{ type: 'text', text: 'Called the approval tools again.' }],
      },
    ];
    const getMessagesByConversationId = vi.fn().mockResolvedValue(stalePersistedMessages);

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 30, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead: vi.fn(),
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([['conversation-1', []]]),
      setMessages,
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId,
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => false,
    });

    render(<ChatPage />);

    await waitFor(() => {
      expect(setMessages).toHaveBeenCalledTimes(1);
    });

    const mergeCallback = setMessages.mock.calls[0][0];
    const optimisticUserMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'again' }],
    };
    const localCompletedAssistantMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: 'Called the approval tools again.' }],
      isStreaming: false,
    };

    const mergedMessages = mergeCallback(new Map([
      ['conversation-1', [optimisticUserMessage, localCompletedAssistantMessage]],
    ]));

    expect(mergedMessages.get('conversation-1')).toEqual([
      ...stalePersistedMessages,
      optimisticUserMessage,
      localCompletedAssistantMessage,
    ]);
  });

  it('settles refreshed realtime approval history without deleting approval context or duplicating terminal tool cards', () => {
    const displayMessages = filterDisplayContent([
      {
        id: 'assistant-approval-required',
        role: 'assistant',
        content: [
          { type: 'intermediate_text', text: 'Preparing the approval request.' },
          {
            type: 'tool_invocation',
            toolInvocationId: 'tool-shared',
            contentItemId: 'content-shared-tool',
            toolId: 'approval_demo',
            functionName: 'approval_required_calculator',
            status: 'requires_approval',
          },
          { type: 'text', text: 'Please approve the request in your UI.' },
        ],
      },
      {
        id: 'assistant-approval-final',
        role: 'assistant',
        content: [
          {
            type: 'tool_invocation',
            toolInvocationId: 'tool-shared',
            contentItemId: 'content-shared-tool',
            toolId: 'approval_demo',
            functionName: 'approval_required_calculator',
            status: 'completed',
          },
          { type: 'text', text: 'The approved result is ready.' },
        ],
      },
    ] as any, {
      showIntermediateMessages: true,
      showReasoningText: true,
      showToolInvocations: true,
    });

    expect(displayMessages).toHaveLength(2);
    expect(displayMessages[0].content.map((item) => ('text' in item ? item.text : undefined)).filter(Boolean)).toEqual([
      'Preparing the approval request.',
      'Please approve the request in your UI.',
    ]);
    expect(displayMessages[0].content[1]).toMatchObject({
      type: 'tool_invocation',
      status: 'completed',
      toolInvocationId: 'tool-shared',
    });
    expect(displayMessages[1].content).toEqual([{ type: 'text', text: 'The approved result is ready.' }]);
  });

  it('normalizes refreshed realtime approval history when pending and terminal tool state share a message', () => {
    const displayMessages = filterDisplayContent([
      {
        id: 'assistant-approval-combined',
        role: 'assistant',
        content: [
          { type: 'intermediate_text', text: 'Preparing the approval request.' },
          {
            type: 'tool_invocation',
            toolInvocationId: 'tool-shared',
            contentItemId: 'content-shared-tool',
            toolId: 'approval_demo',
            functionName: 'approval_required_calculator',
            status: 'requires_approval',
          },
          {
            type: 'tool_invocation',
            toolInvocationId: 'tool-shared',
            contentItemId: 'content-shared-tool',
            toolId: 'approval_demo',
            functionName: 'approval_required_calculator',
            status: 'completed',
          },
          { type: 'text', text: 'The approved result is ready.' },
        ],
      },
    ] as any, {
      showIntermediateMessages: true,
      showReasoningText: true,
      showToolInvocations: true,
    });

    expect(displayMessages).toHaveLength(1);
    expect(displayMessages[0].content.filter((item) => item.type === 'tool_invocation')).toEqual([
      {
        type: 'tool_invocation',
        toolInvocationId: 'tool-shared',
        contentItemId: 'content-shared-tool',
        toolId: 'approval_demo',
        functionName: 'approval_required_calculator',
        status: 'completed',
      },
    ]);
  });

  it('does not mark a loaded conversation as read when it has no unread state', async () => {
    const markConversationRead = vi.fn();

    useConversationMock.mockReturnValue({
      activeConversationId: 'conversation-1',
      currentConversation: { id: 'conversation-1', latestMessageSequence: 4, hasUnread: false },
      markConversationActivity: vi.fn(),
      markConversationRead,
      isConversationActive: (id: string) => id === 'conversation-1',
    });
    useMessagesMock.mockReturnValue({
      messages: new Map([
        ['conversation-1', [
          { id: 'message-1', sequence: 4, role: 'user', content: [{ type: 'text', text: 'hi' }] },
        ]],
      ]),
      setMessages: vi.fn(),
    });
    useServicesMock.mockReturnValue({
      messageService: {
        getMessagesByConversationId: vi.fn(),
      },
    });
    useRunActivityMock.mockReturnValue({
      isConversationWaiting: () => false,
    });

    render(<ChatPage />);

    await waitFor(() => {
      expect(markConversationRead).not.toHaveBeenCalled();
    });
  });
});

describe('Saved image optimistic history reconciliation', () => {
  const source = (mediaId: string, url: string) => ({ type: 'image' as const, mediaId, url, urlExpiresAt: '2099-01-01T00:00:00Z' });

  it('keeps local image bytes through task history hydration while accepting canonical metadata', () => {
    const preview = 'data:image/png;base64,bG9jYWw=';
    const local: ChatMessage = { id: 'voice-input', role: 'user', content: [source('uploaded', preview)] };
    const fetched: ChatMessage = { ...local, sequence: 4,
      content: [{ ...source('uploaded', 'https://storage.blob.core.windows.net/image'), contentItemId: 'canonical-image' }] };
    const merged = mergeFetchedMessages([fetched], [local], 4);

    expect(merged).toEqual([{ ...fetched, content: [{ ...fetched.content[0], url: preview }] }]);
    expect(mergeFetchedMessages([fetched], merged, 4)).toEqual(merged);
    expect(fetched.content[0]).toMatchObject({ url: 'https://storage.blob.core.windows.net/image' });
  });

  it('does not retain local previews for replaced or removed media', () => {
    const local: ChatMessage = { id: 'input', role: 'user', content: [source('old-image', 'data:image/png;base64,bG9jYWw=')] };
    const replaced = { ...local, content: [source('new-image', '/new.png')] };
    const removed = { ...local, content: [{ type: 'text' as const, text: 'Removed' }] };

    expect(mergeFetchedMessages([replaced], [local])).toEqual([replaced]);
    expect(mergeFetchedMessages([removed], [local])).toEqual([removed]);
    expect(mergeFetchedMessages([replaced], [])).toEqual([replaced]);
  });

  it('matches a selected saved image by media ID before the Run acknowledgment despite a new signed URL', () => {
    const old = { id: 'older-user', sequence: 3, role: 'user', content: [{ type: 'text' as const, text: 'Earlier turn' }] };
    const local = { renderKey: 'optimistic-user', role: 'user', content: [{ type: 'text' as const, text: 'Make it yellow' }, source('saved-image', '/saved.png?old')] };
    const fetched = { id: 'persisted-user', sequence: 4, role: 'user', content: [{ type: 'text' as const, text: 'Make it yellow' }, source('saved-image', '/saved.png?new')] };
    const merged = mergeFetchedMessages([old, fetched], [old, local], 4);

    expect(merged).toHaveLength(2);
    expect(merged[1]).toEqual({ ...fetched, renderKey: 'optimistic-user' });
  });

  it('reconciles a sent selection by mask identity across URL rotation and distinguishes edits to different areas', () => {
    const row = (maskMediaId: string, maskUrl: string) => ({ role: 'user',
      content: [{ ...source('saved-image', '/original.png'), editSelection: { maskMediaId, maskUrl } }] });
    const local = { ...row('area', 'data:image/png;base64,cGFpbnQ='), renderKey: 'local-selection' };
    const saved = { ...row('area', '/signed-mask'), id: 'saved', sequence: 1 };
    expect(mergeFetchedMessages([saved], [local])).toEqual([{ ...saved, renderKey: local.renderKey }]);
    const anotherEdit = { ...row('different-area', '/other-mask'), id: 'other', sequence: 1 };
    expect(mergeFetchedMessages([anotherEdit], [local])).toHaveLength(2);
  });

  it('does not merge different media IDs even with identical prompt and delivery URL', () => {
    const local = { role: 'user', content: [{ type: 'text' as const, text: 'Edit it' }, source('image-a', '/same.png')] };
    const fetched = { id: 'user-b', role: 'user', content: [{ type: 'text' as const, text: 'Edit it' }, source('image-b', '/same.png')] };

    expect(mergeFetchedMessages([fetched], [local])).toHaveLength(2);
  });

  it('retains an assistant render key when matching fetched history replaces the streaming row', () => {
    const local = { renderKey: 'streaming-assistant', role: 'assistant', isStreaming: true, content: [{ type: 'text' as const, text: 'Done' }] };
    const fetched = { id: 'assistant', role: 'assistant', content: [{ type: 'text' as const, text: 'Done editing.' }] };

    expect(mergeFetchedMessages([fetched], [local])[0]).toEqual({ ...fetched, renderKey: 'streaming-assistant' });
  });
});
