import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationContext } from './ConversationContext';
import { MessagesContext } from './MessagesContext';
import { MessagesProvider } from './MessagesProvider';
import { RunActivityContext } from './RunActivityContext';
import { RunActivityProvider } from './RunActivityProvider';
import { ServicesContext } from './ServicesContext';
import { SettingsContext } from './SettingsContext';

const TestProbe = () => {
  const context = React.useContext(RunActivityContext);

  if (!context) {
    throw new Error('RunActivityContext not available');
  }

  return (
    <>
      <button onClick={() => context.registerPendingRun('conversation-1', 'run-1')}>register</button>
      <button onClick={() => context.markPendingRunCancelling('conversation-1', 'run-1')}>mark cancelling</button>
      <button onClick={() => {
        context.clearPendingRun('conversation-1', { runId: 'run-1' });
        context.registerPendingRun('conversation-1', 'replacement-run');
      }}>replace run</button>
      <div data-testid="pending-run-id">{context.pendingRuns.get('conversation-1')?.runId ?? 'missing'}</div>
      <div data-testid="recovery-state">{context.pendingRuns.get('conversation-1')?.recoveryState ?? 'missing'}</div>
      <div data-testid="status-detail">{context.pendingRuns.get('conversation-1')?.statusDetail ?? 'none'}</div>
      <pre data-testid="pending-approval">
        {JSON.stringify(context.pendingRuns.get('conversation-1')?.pendingApproval ?? null)}
      </pre>
    </>
  );
};

describe('RunActivityProvider', () => {
  it('conditionally clears only the matching approval and never erases a later approval or another conversation', () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ServicesContext.Provider value={{ runChatService: {} } as any}>
        <ConversationContext.Provider value={{ activeConversationId: null } as any}>
          <SettingsContext.Provider value={{ settings: {} } as any}>
            <MessagesContext.Provider value={{ messages: new Map() } as any}>
              <RunActivityProvider>{children}</RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>
    );
    const { result } = renderHook(() => React.useContext(RunActivityContext)!, { wrapper });
    const approval = { approvalRequestId: 'approval-1', checkpointId: 'checkpoint', status: 'pending' as const,
      summary: 'Approve', createdAt: '2026-09-07T00:00:00Z', gatedToolCalls: [] };

    act(() => {
      result.current.setPendingRunApproval('conversation-1', 'run-1', approval);
      result.current.setPendingRunApproval('conversation-2', 'run-2', approval);
    });
    act(() => result.current.setPendingRunApproval('conversation-1', 'run-1', null, { expectedApprovalRequestId: 'approval-1' }));

    expect(result.current.pendingRuns.get('conversation-1')?.pendingApproval).toBeNull();
    act(() => result.current.setPendingRunApproval('conversation-1', 'run-1', { ...approval, approvalRequestId: 'approval-2' }));
    act(() => {
      result.current.setPendingRunApproval('conversation-1', 'run-1', null, { expectedApprovalRequestId: 'approval-1' });
      result.current.setPendingRunApproval('conversation-1', 'run-1', approval, { expectedApprovalRequestId: null });
      result.current.clearPendingRun('conversation-1', { runId: 'run-1', expectedApprovalRequestId: null });
      result.current.clearPendingRun('conversation-1', { runId: 'old-run' });
    });

    expect(result.current.pendingRuns.get('conversation-1')?.pendingApproval?.approvalRequestId).toBe('approval-2');
    expect(result.current.pendingRuns.get('conversation-2')?.pendingApproval).toEqual(approval);
    act(() => result.current.clearPendingRun('conversation-1', { runId: 'run-1' }));
    act(() => result.current.setPendingRunApproval('conversation-1', 'run-1', approval, { expectedApprovalRequestId: null }));

    expect(result.current.pendingRuns.has('conversation-1')).toBe(false);
  });

  const findLatestActiveRun = vi.fn();
  const recoverRun = vi.fn();
  const continueRunFromRecovery = vi.fn();
  const waitForTerminalRun = vi.fn();
  const addStreamingAssistantMessage = vi.fn();
  const updateStreamingAssistantMessage = vi.fn();
  const updateStreamingAssistantContentItem = vi.fn();
  const updateStreamingAssistantReasoning = vi.fn();
  const completeStreamingAssistantMessage = vi.fn();
  const associateRunWithMessages = vi.fn();
  const markRunAssistantMessageIncomplete = vi.fn();
  let hiddenState = false;

  beforeEach(() => {
    vi.clearAllMocks();
    findLatestActiveRun.mockResolvedValue(null);
    window.sessionStorage.clear();
    hiddenState = false;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hiddenState,
    });
  });

  afterEach(() => vi.useRealTimers());

  it.each(['previous', 'next'])('restores a distinct canonical result even when the %s snapshot matches older history content and sources', async partialMessageId => {
    const content = [{ type: 'text', text: 'Repeated saved answer' }];
    const webSources = { version: 1, entries: [{ sourceRef: 'historical', toolInvocationId: 'original-search', url: 'https://example.com',
        observedKind: 'search_result', observedAt: '2026-10-20T12:00:00Z', citedInAnswer: true }] };

    recoverRun.mockResolvedValue({ run: { id: 'run-1', conversationId: 'conversation-1', status: 'completed', resultMessageId: 'next' },
      snapshot: { runId: 'run-1', status: 'completed', latestSequence: 3, resultMessageId: 'next',
        partialMessage: { messageId: partialMessageId, contentItems: content, webSources } },
      result: { message: { id: 'next', content, webSources } }, finalStatus: 'completed' });
    window.sessionStorage.setItem('gaia.pendingConversationRuns', JSON.stringify({
      'conversation-1': { conversationId: 'conversation-1', runId: 'run-1', createdAt: '2026-10-20T00:00:00Z', recoveryState: 'detached' },
    }));
    render(
      <ServicesContext.Provider value={{ runChatService: { findLatestActiveRun, recoverRun, continueRunFromRecovery, waitForTerminalRun } } as any}>
        <ConversationContext.Provider value={{ activeConversationId: 'conversation-1', markConversationActivity: vi.fn() } as any}>
          <SettingsContext.Provider value={{ settings: {} } as any}>
            <MessagesContext.Provider value={{ messages: new Map([['conversation-1', [{ id: 'previous', role: 'assistant', content, webSources }]]]),
              associateRunWithMessages, addStreamingAssistantMessage, completeStreamingAssistantMessage } as any}>
              <RunActivityProvider><TestProbe /></RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>,
    );

    await waitFor(() => expect(completeStreamingAssistantMessage).toHaveBeenCalledWith(content, 'conversation-1',
      expect.objectContaining({ messageId: 'next', runId: 'run-1', webSources })));

    expect(screen.getByTestId('recovery-state')).toHaveTextContent('missing');
  });

  it.each(['completed', 'failed', 'cancelled'] as const)('retains snapshot-only sources and voice after a sparse %s continuation', async finalStatus => {
    const webSources = { version: 1, entries: [{ sourceRef: 'snapshot', toolInvocationId: 'lookup', url: 'https://example.com',
      observedKind: 'search_result', observedAt: '2026-10-20T12:00:00Z', citedInAnswer: false }] };
    const voice = { sessionId: 'call', kind: 'task_result' };

    recoverRun.mockResolvedValue({ run: { id: 'run-1', conversationId: 'conversation-1', status: 'running' },
      snapshot: { runId: 'run-1', conversationId: 'conversation-1', status: 'running', latestSequence: 2,
        partialMessage: { messageId: 'saved', contentItems: [], webSources, voice } },
      result: null, finalStatus: 'running' });
    continueRunFromRecovery.mockResolvedValue({ runId: 'run-1', conversationId: 'conversation-1', resultMessageId: 'saved',
      content: [], text: '', reasoningText: '', finalStatus, webSources, voice,
      result: { message: { id: 'saved', content: [] } } });
    window.sessionStorage.setItem('gaia.pendingConversationRuns', JSON.stringify({
      'conversation-1': { conversationId: 'conversation-1', runId: 'run-1', createdAt: '2026-09-10T00:00:00Z', recoveryState: 'detached' },
    }));
    render(
      <ServicesContext.Provider value={{ runChatService: { findLatestActiveRun, recoverRun, continueRunFromRecovery, waitForTerminalRun } } as any}>
        <ConversationContext.Provider value={{ activeConversationId: 'conversation-1', markConversationActivity: vi.fn() } as any}>
          <SettingsContext.Provider value={{ settings: { showToolInvocations: false } } as any}>
            <MessagesContext.Provider value={{ messages: new Map([['conversation-1', [{ role: 'user', content: [] }]]]),
              associateRunWithMessages, addStreamingAssistantMessage, updateStreamingAssistantMessage,
              updateStreamingAssistantContentItem, updateStreamingAssistantReasoning, completeStreamingAssistantMessage,
              addRunFailure: vi.fn() } as any}>
              <RunActivityProvider><TestProbe /></RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>,
    );

    await waitFor(() => expect(completeStreamingAssistantMessage).toHaveBeenCalledWith([], 'conversation-1',
      expect.objectContaining({ messageId: 'saved', runId: 'run-1', webSources, voice,
        ...(finalStatus === 'failed' ? { isIncomplete: true } : {}) })));

    expect(screen.getByTestId('recovery-state')).toHaveTextContent('missing');
  });

  it.each(['sources', 'voice'] as const)('hydrates terminal %s even when the saved message content is already in history', async kind => {
    const content = [{ type: 'text', text: 'Saved answer' }];
    const metadata = kind === 'sources' ? { webSources: { version: 1, entries: [] } }
      : { voice: { sessionId: 'call', kind: 'task_result' } };

    recoverRun.mockResolvedValue({ run: { id: 'run-1', conversationId: 'conversation-1', status: 'completed', resultMessageId: 'saved' },
      snapshot: { runId: 'run-1', status: 'completed', latestSequence: 3, resultMessageId: 'saved',
        partialMessage: { messageId: 'saved', contentItems: content, ...metadata } }, result: null, finalStatus: 'completed' });
    window.sessionStorage.setItem('gaia.pendingConversationRuns', JSON.stringify({
      'conversation-1': { conversationId: 'conversation-1', runId: 'run-1', createdAt: '2026-10-20T00:00:00Z', recoveryState: 'detached' },
    }));
    render(
      <ServicesContext.Provider value={{ runChatService: { findLatestActiveRun, recoverRun, continueRunFromRecovery, waitForTerminalRun } } as any}>
        <ConversationContext.Provider value={{ activeConversationId: 'conversation-1', markConversationActivity: vi.fn() } as any}>
          <SettingsContext.Provider value={{ settings: {} } as any}>
            <MessagesContext.Provider value={{ messages: new Map([['conversation-1', [{ id: 'saved', role: 'assistant', content }]]]),
              associateRunWithMessages, addStreamingAssistantMessage, completeStreamingAssistantMessage } as any}>
              <RunActivityProvider><TestProbe /></RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>,
    );

    await waitFor(() => expect(completeStreamingAssistantMessage).toHaveBeenCalledWith(content, 'conversation-1',
      expect.objectContaining({ messageId: 'saved', ...metadata })));
  });

  it.each(['generate_image', 'edit_image'])('restores failed-run status without duplicating the saved %s result', async functionName => {
    const addRunFailure = vi.fn();
    const content = [{ type: 'tool_invocation', toolInvocationId: 'image-call', functionName, status: 'completed',
      displayResult: { images: [{ type: 'image', mediaId: 'saved', url: '/saved.png' }] } }];

    recoverRun.mockResolvedValue({ run: { id: 'run-1', conversationId: 'conversation-1', status: 'failed', resultMessageId: 'saved-message' },
      snapshot: { runId: 'run-1', status: 'failed', errorCode: 'provider_timeout', errorMessage: 'Timed out', latestSequence: 8,
        resultMessageId: 'saved-message', partialMessage: { contentItems: content } }, result: null, finalStatus: 'failed' });
    window.sessionStorage.setItem('gaia.pendingConversationRuns', JSON.stringify({
      'conversation-1': { conversationId: 'conversation-1', runId: 'run-1', createdAt: '2026-09-10T00:00:00Z', recoveryState: 'detached' },
    }));
    render(
      <ServicesContext.Provider value={{ runChatService: { findLatestActiveRun, recoverRun, continueRunFromRecovery, waitForTerminalRun } } as any}>
        <ConversationContext.Provider value={{ activeConversationId: 'conversation-1', markConversationActivity: vi.fn() } as any}>
          <SettingsContext.Provider value={{ settings: {} } as any}>
            <MessagesContext.Provider value={{ messages: new Map([['conversation-1', [
              { id: 'user', role: 'user', content: [{ type: 'text', text: 'Edit' }] },
              { id: 'saved-message', role: 'assistant', content },
            ]]]), associateRunWithMessages, addStreamingAssistantMessage, completeStreamingAssistantMessage,
              markRunAssistantMessageIncomplete, addRunFailure } as any}>
              <RunActivityProvider><TestProbe /></RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>,
    );
    await waitFor(() => expect(addRunFailure).toHaveBeenCalledWith('conversation-1', expect.objectContaining({ runId: 'run-1', code: 'provider_timeout' })));

    expect(addRunFailure).toHaveBeenCalledTimes(1);
    expect(markRunAssistantMessageIncomplete).toHaveBeenCalledWith('conversation-1', 'run-1', 'saved-message');
    expect(completeStreamingAssistantMessage).not.toHaveBeenCalled();
    expect(addStreamingAssistantMessage).not.toHaveBeenCalled();
    expect(continueRunFromRecovery).not.toHaveBeenCalled();
    expect(screen.getByTestId('recovery-state')).toHaveTextContent('missing');
  });

  it.each(['completed', 'failed', 'cancelled'] as const)('discards hidden-only terminal %s recovery instead of completing an empty row', async status => {
    const discard = vi.fn();
    const content = [{ type: 'tool_invocation', toolInvocationId: 'diagnostic', functionName: 'lookup', status: 'completed' }];

    recoverRun.mockResolvedValue({ run: { id: 'run-1', conversationId: 'conversation-1', status },
      snapshot: { runId: 'run-1', conversationId: 'conversation-1', status, partialMessage: { contentItems: content }, latestSequence: 2 },
      result: { message: { id: 'message', content } }, finalStatus: status });
    window.sessionStorage.setItem('gaia.pendingConversationRuns', JSON.stringify({
      'conversation-1': { conversationId: 'conversation-1', runId: 'run-1', createdAt: '2026-09-10T00:00:00Z', recoveryState: 'detached' },
    }));
    render(
      <ServicesContext.Provider value={{ runChatService: { findLatestActiveRun, recoverRun, continueRunFromRecovery, waitForTerminalRun } } as any}>
        <ConversationContext.Provider value={{ activeConversationId: 'conversation-1', markConversationActivity: vi.fn() } as any}>
          <SettingsContext.Provider value={{ settings: { showToolInvocations: false } } as any}>
            <MessagesContext.Provider value={{ messages: new Map([['conversation-1', [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]]]), associateRunWithMessages, addStreamingAssistantMessage,
              updateStreamingAssistantMessage, updateStreamingAssistantContentItem, updateStreamingAssistantReasoning,
              completeStreamingAssistantMessage, discardStreamingAssistantMessage: discard, addRunFailure: vi.fn() } as any}>
              <RunActivityProvider><TestProbe /></RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>,
    );
    await waitFor(() => expect(discard).toHaveBeenCalledWith('conversation-1'));

    expect(completeStreamingAssistantMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['generate_image', 'completed'], ['generate_image', 'failed'], ['generate_image', 'cancelled'],
    ['edit_image', 'completed'], ['edit_image', 'failed'], ['edit_image', 'cancelled'],
  ].flatMap(([functionName, finalStatus]) => [
    [functionName, finalStatus, true], [functionName, finalStatus, false],
  ] as const))('retains hidden-details %s media during background recovery ending %s (canonical=%s)', async (functionName, finalStatus, canonicalAvailable) => {
    const image = { type: 'tool_invocation', toolInvocationId: 'image-tool', contentItemId: 'image-content',
      functionName, status: 'completed', displayResult: { value: { images: [{ type: 'image', mediaId: 'saved-image' }] } } };
    const other = { type: 'tool_invocation', toolInvocationId: 'other-tool', functionName: 'lookup', status: 'completed' };
    const approval = { ...other, toolInvocationId: 'approval-tool', status: 'requires_approval',
      pendingApproval: { approvalRequestId: 'approval-1' } };
    const content = [image, other, approval];
    const snapshotContent = canonicalAvailable ? content : [{ ...image, status: 'executing', displayResult: undefined }];
    const snapshot = { runId: 'run-1', conversationId: 'conversation-1', status: 'running', latestSequence: 1,
      partialMessage: { messageId: null, contentItems: snapshotContent }, pendingApproval: null };

    recoverRun.mockResolvedValue({ run: { id: 'run-1', conversationId: 'conversation-1', status: 'running' },
      snapshot, result: null, finalStatus: 'running' });
    continueRunFromRecovery.mockImplementationOnce(async (_snapshot, handlers) => {
      await handlers.onToolInvocationUpdated(image, {}, 2);
      await handlers.onToolInvocationUpdated(other, {}, 3);
      await handlers.onToolInvocationUpdated(approval, {}, 4);

      return { runId: 'run-1', conversationId: 'conversation-1', finalStatus, content, resultMessageId: 'saved-message',
        result: canonicalAvailable ? { message: { id: 'saved-message', sequence: 8, role: 'assistant', content } } : null };
    });
    window.sessionStorage.setItem('gaia.pendingConversationRuns', JSON.stringify({
      'conversation-1': { conversationId: 'conversation-1', runId: 'run-1', createdAt: '2026-09-09T00:00:00Z', recoveryState: 'detached' },
    }));
    render(
      <ServicesContext.Provider value={{ runChatService: { findLatestActiveRun, recoverRun, continueRunFromRecovery, waitForTerminalRun } } as any}>
        <ConversationContext.Provider value={{ activeConversationId: 'conversation-1', markConversationActivity: vi.fn() } as any}>
          <SettingsContext.Provider value={{ settings: { showToolInvocations: false } } as any}>
            <MessagesContext.Provider value={{ messages: new Map([['conversation-1', [{ id: 'user-1', role: 'user', content: [] }]]]),
              associateRunWithMessages, addStreamingAssistantMessage, updateStreamingAssistantMessage,
              updateStreamingAssistantContentItem, updateStreamingAssistantReasoning, completeStreamingAssistantMessage,
              markRunAssistantMessageIncomplete } as any}>
              <RunActivityProvider><TestProbe /></RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>,
    );
    await waitFor(() => expect(completeStreamingAssistantMessage).toHaveBeenCalledWith(
      [image, approval], 'conversation-1', expect.objectContaining({ messageId: 'saved-message', ...(canonicalAvailable ? { sequence: 8 } : {}),
        ...(finalStatus === 'failed' ? { isIncomplete: true } : {}) }),
    ));

    expect(updateStreamingAssistantContentItem).toHaveBeenCalledWith('conversation-1', snapshotContent[0]);
    expect(updateStreamingAssistantContentItem).toHaveBeenCalledWith('conversation-1', image, { receivedSequence: 2 });
    expect(updateStreamingAssistantContentItem).toHaveBeenCalledWith('conversation-1', approval, { receivedSequence: 4 });
    expect(updateStreamingAssistantContentItem.mock.calls.some(([, item]) => item.toolInvocationId === 'other-tool')).toBe(false);
    expect(completeStreamingAssistantMessage.mock.calls.at(-1)?.[0].filter((item: { toolInvocationId?: string }) => item.toolInvocationId === 'image-tool')).toEqual([image]);
    expect(continueRunFromRecovery).toHaveBeenCalledOnce();
  });

  const renderObservedApproval = async () => {
    vi.useFakeTimers();
    const approval = { approvalRequestId: 'approval-1', checkpointId: 'checkpoint-1', summary: 'Approve delayed tool',
      status: 'pending' as const, createdAt: '2026-09-07T00:00:00Z', gatedToolCalls: [] };
    const tool = { type: 'tool_invocation' as const, toolInvocationId: 'original-tool', contentItemId: 'original-content',
      toolId: 'delayed-tool', functionName: 'delayed_tool', status: 'requires_approval' as const,
      displayArguments: { value: { fixture: 'browser-other-client' }, redactions: [], collapsed: [] } };
    const recovery = { finalStatus: 'running', result: null,
      run: { id: 'run-1', conversationId: 'conversation-1', status: 'running' },
      snapshot: { runId: 'run-1', conversationId: 'conversation-1', status: 'running', latestSequence: 4,
        pendingApproval: approval, partialMessage: { messageId: null, contentItems: [tool] } },
    };
    const service = {
      findLatestActiveRun: vi.fn(async (conversationId: string) => conversationId === 'conversation-1' ? recovery.run : null),
      recoverRun: vi.fn().mockResolvedValue(recovery),
      continueRunFromRecovery: vi.fn((_snapshot, _handlers, options: { signal: AbortSignal }) => (
        new Promise<never>((_resolve, reject) => options.signal.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        }, { once: true }))
      )),
      approveRunApproval: vi.fn(), rejectRunApproval: vi.fn(),
    };
    const services = { runChatService: service };
    const navigation = { activeConversationId: 'conversation-1' };
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ServicesContext.Provider value={services as any}>
        <ConversationContext.Provider value={{ ...navigation, markConversationActivity: vi.fn() } as any}>
          <SettingsContext.Provider value={{ settings: {} } as any}>
            <MessagesProvider><RunActivityProvider>{children}</RunActivityProvider></MessagesProvider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>
    );
    const view = renderHook(() => ({ messages: React.useContext(MessagesContext)!, activity: React.useContext(RunActivityContext)! }), { wrapper });

    await act(async () => {});

    expect(view.result.current.activity.pendingRuns.get('conversation-1')?.pendingApproval).toEqual(approval);
    const getTools = () => view.result.current.messages.messages.get('conversation-1')!
      .flatMap(message => message.content).filter(item => item.type === 'tool_invocation');

    return { ...view, service, navigation, approval, tool, recovery, getTools };
  };

  it.each(['approved', 'executing', 'rejected'] as const)('recovers a cold approval decided by another client (%s) without a local submission', async status => {
    const scenario = await renderObservedApproval();
    const serverTool = { ...scenario.tool, status };

    scenario.service.recoverRun.mockResolvedValue({ ...scenario.recovery,
      finalStatus: status === 'rejected' ? 'cancelled' : 'running',
      snapshot: { ...scenario.recovery.snapshot, latestSequence: 7, pendingApproval: null,
        partialMessage: { messageId: null, contentItems: [serverTool] } },
    });
    await act(async () => vi.advanceTimersByTimeAsync(2000));

    expect(scenario.result.current.activity.pendingRuns.get('conversation-1')?.pendingApproval ?? null).toBeNull();
    expect(scenario.getTools()).toEqual([serverTool]);
    expect(scenario.service.recoverRun).toHaveBeenCalledTimes(2);
    expect(scenario.service.continueRunFromRecovery).toHaveBeenCalledTimes(status === 'rejected' ? 0 : 1);

    if (status !== 'rejected') {
      const [snapshot, handlers] = scenario.service.continueRunFromRecovery.mock.calls[0];

      expect(snapshot).toMatchObject({ latestSequence: 7, pendingApproval: null });
      await act(async () => handlers.onToolInvocationUpdated({ ...serverTool, status: 'executing' }));

      expect(scenario.getTools()).toEqual([{ ...serverTool, status: 'executing' }]);
    }

    expect(scenario.service.approveRunApproval).not.toHaveBeenCalled();
    expect(scenario.service.rejectRunApproval).not.toHaveBeenCalled();
    scenario.unmount();
  });

  it('keeps a pending approval authoritative across observation failure, then restores a later approval', async () => {
    const scenario = await renderObservedApproval();

    scenario.service.recoverRun.mockRejectedValueOnce(new Error('Recovery unavailable'));
    await act(async () => vi.advanceTimersByTimeAsync(2000));

    expect(scenario.result.current.activity.pendingRuns.get('conversation-1')?.pendingApproval).toEqual(scenario.approval);
    expect(scenario.getTools()).toEqual([scenario.tool]);
    const laterApproval = { ...scenario.approval, approvalRequestId: 'approval-2' };
    const laterTool = { ...scenario.tool, toolInvocationId: 'later-tool', contentItemId: 'later-content' };

    scenario.service.recoverRun.mockResolvedValue({ ...scenario.recovery,
      snapshot: { ...scenario.recovery.snapshot, latestSequence: 12, pendingApproval: laterApproval,
        partialMessage: { messageId: null, contentItems: [{ ...scenario.tool, status: 'completed' }, laterTool] } },
    });
    await act(async () => vi.advanceTimersByTimeAsync(2000));

    expect(scenario.result.current.activity.pendingRuns.get('conversation-1')?.pendingApproval).toEqual(laterApproval);
    expect(scenario.getTools()).toEqual([{ ...scenario.tool, status: 'completed' }, laterTool]);
    expect(scenario.service.continueRunFromRecovery).not.toHaveBeenCalled();
    expect(scenario.service.approveRunApproval).not.toHaveBeenCalled();
    scenario.unmount();
  });

  it.each(['local-clear', 'later-approval', 'navigate', 'logout'] as const)('ignores an approval observation after %s', async action => {
    const scenario = await renderObservedApproval();
    let resolveObservation!: (value: unknown) => void;

    scenario.service.recoverRun.mockReturnValueOnce(new Promise(resolve => { resolveObservation = resolve; }));
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    const signal = scenario.service.recoverRun.mock.calls[1][1].signal as AbortSignal;
    const laterApproval = { ...scenario.approval, approvalRequestId: 'approval-2' };

    act(() => {
      if (action === 'local-clear') scenario.result.current.activity.setPendingRunApproval('conversation-1', 'run-1', null,
        { expectedApprovalRequestId: 'approval-1' });
      else if (action === 'later-approval') scenario.result.current.activity.setPendingRunApproval('conversation-1', 'run-1', laterApproval);
      else if (action === 'logout') scenario.result.current.activity.clearPendingRun('conversation-1', { runId: 'run-1' });
      else scenario.navigation.activeConversationId = 'conversation-2';
    });
    scenario.rerender();

    expect(signal.aborted).toBe(true);
    await act(async () => resolveObservation({ ...scenario.recovery, snapshot: { ...scenario.recovery.snapshot,
      pendingApproval: null, partialMessage: { messageId: null, contentItems: [{ ...scenario.tool, status: 'executing' }] },
    } }));

    expect(scenario.getTools()).toEqual([scenario.tool]);
    expect(scenario.service.continueRunFromRecovery).not.toHaveBeenCalled();

    if (action === 'later-approval') {
      expect(scenario.result.current.activity.pendingRuns.get('conversation-1')?.pendingApproval).toEqual(laterApproval);
    }

    scenario.unmount();
  });

  it.each([
    ['requires_approval', undefined, false], ['requires_approval', true, false], ['requires_approval', false, false],
    ['executing', undefined, false], ['executing', true, false], ['executing', false, false],
    ['approved', true, true], ['requires_approval', true, true],
  ] as const)('hydrates the original cold %s row and reloads it with showToolInvocations=%s', async (toolStatus, showToolInvocations, voiceTask) => {
    const voice = voiceTask ? { sessionId: 'call', taskId: 'task', kind: 'task_result' as const } : undefined;
    const tool = { type: 'tool_invocation' as const, toolInvocationId: 'original-tool', contentItemId: 'original-tool-content',
      toolId: 'delayed-tool', functionName: 'delayed_tool', status: toolStatus,
      displayArguments: { value: { delay: 10 }, redactions: [], collapsed: [] } };
    const pendingApproval = toolStatus === 'requires_approval'
      ? { approvalRequestId: 'approval-cold', checkpointId: 'checkpoint-cold', summary: 'Approve delayed tool',
          status: 'pending', createdAt: '2026-09-07T00:00:00Z', gatedToolCalls: [] }
      : null;
    const previewText = { type: 'text' as const, contentItemId: 'approval-prompt',
      text: pendingApproval ? 'Please approve this action.' : 'Running delayed tool.' };
    const continueDiscoveredRun = vi.fn().mockImplementation((_snapshot, _handlers, options: { signal: AbortSignal }) => (
      new Promise<never>((_resolve, reject) => options.signal.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      }, { once: true }))
    ));

    findLatestActiveRun.mockResolvedValue({ id: 'run-cold', conversationId: 'conversation-1', status: 'running' });
    recoverRun.mockResolvedValue({ finalStatus: 'running', result: null,
      run: { id: 'run-cold', triggerMessageId: 'user-original', status: 'running' },
      snapshot: { runId: 'run-cold', conversationId: 'conversation-1', status: 'running', statusDetail: pendingApproval ? 'waiting_for_approval' : null,
        latestSequence: 4, pendingApproval, partialMessage: { messageId: 'assistant-original', voice, contentItems: [tool, previewText] } },
    });
    const services = { runChatService: { findLatestActiveRun, recoverRun, continueRunFromRecovery: continueDiscoveredRun, waitForTerminalRun } };
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ServicesContext.Provider value={services as any}>
        <ConversationContext.Provider value={{ activeConversationId: 'conversation-1', markConversationActivity: vi.fn() } as any}>
          <SettingsContext.Provider value={{ settings: { showToolInvocations } } as any}>
            <MessagesProvider><RunActivityProvider>{children}</RunActivityProvider></MessagesProvider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>
    );
    const useStateProbe = () => ({ messages: React.useContext(MessagesContext)!, activity: React.useContext(RunActivityContext)! });
    const cold = renderHook(useStateProbe, { wrapper });

    await waitFor(() => expect(cold.result.current.activity.pendingRuns.get('conversation-1')).toMatchObject({
      recoveryState: 'attached', pendingApproval,
    }));
    const coldContent = cold.result.current.messages.messages.get('conversation-1')!.flatMap(message => message.content);

    expect(coldContent.filter(item => item.type === 'tool_invocation')).toEqual(showToolInvocations === false ? [] : [tool]);
    expect(coldContent).toContainEqual(previewText);

    if (voice) expect(cold.result.current.messages.messages.get('conversation-1')!.find(row => row.id === 'assistant-original')?.voice).toEqual(voice);

    expect(cold.result.current.activity.isConversationWaiting('conversation-1')).toBe(true);
    expect(findLatestActiveRun).toHaveBeenCalledTimes(1);
    expect(recoverRun).toHaveBeenCalledTimes(1);
    expect(continueDiscoveredRun).toHaveBeenCalledTimes(pendingApproval ? 0 : 1);

    if (!pendingApproval) {
      expect(continueDiscoveredRun).toHaveBeenCalledWith(expect.objectContaining({ latestSequence: 4, pendingApproval: null }),
        expect.any(Object), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    }

    cold.unmount();

    const reloaded = renderHook(useStateProbe, { wrapper });

    await act(async () => {});
    act(() => reloaded.result.current.messages.setMessages(new Map([['conversation-1', [
      { id: 'user-original', role: 'user', content: [{ type: 'text', text: 'Run delayed tool' }] },
      { id: 'assistant-original', role: 'assistant', content: [
        ...(!pendingApproval && showToolInvocations !== false ? [tool] : []), previewText,
      ] },
    ]]])));
    await waitFor(() => expect(reloaded.result.current.activity.pendingRuns.get('conversation-1')?.recoveryState).toBe('attached'));
    reloaded.rerender();
    const getTools = () => reloaded.result.current.messages.messages.get('conversation-1')!
      .flatMap(message => message.content).filter(item => item.type === 'tool_invocation');

    expect(getTools()).toEqual(showToolInvocations === false ? [] : [tool]);

    if (voice) expect(reloaded.result.current.messages.messages.get('conversation-1')!.find(row => row.id === 'assistant-original')?.voice).toEqual(voice);

    expect(findLatestActiveRun).toHaveBeenCalledTimes(1);
    expect(reloaded.result.current.activity.isConversationWaiting('conversation-1')).toBe(true);
    expect(continueDiscoveredRun).toHaveBeenCalledTimes(pendingApproval ? 0 : 2);

    if (showToolInvocations !== false) {
      const statuses = pendingApproval ? ['approved', 'executing'] as const : ['completed'] as const;
      for (const status of statuses) {
        act(() => reloaded.result.current.messages.updateStreamingAssistantContentItem('conversation-1', { ...tool, status, displayArguments: undefined }));
        expect(getTools()).toEqual([{ ...tool, status }]);
      }
    }
  });

  it.each([
    ['requires_approval', 'history-first'], ['requires_approval', 'recovery-first'],
    ['executing', 'history-first'], ['executing', 'recovery-first'],
  ] as const)('hydrates a restored %s Run when responses arrive %s', async (toolStatus, responseOrder) => {
    const tool = { type: 'tool_invocation' as const, toolInvocationId: 'original-tool', contentItemId: 'original-content',
      toolId: 'delayed-tool', functionName: 'delayed_tool', status: toolStatus };
    const pendingApproval = toolStatus === 'requires_approval'
      ? { approvalRequestId: 'approval-1', checkpointId: 'checkpoint-1', summary: 'Approve delayed tool',
          status: 'pending', createdAt: '2026-09-07T00:00:00Z', gatedToolCalls: [] }
      : null;
    const recovery = { finalStatus: 'running', result: null,
      run: { id: 'run-1', conversationId: 'conversation-1', triggerMessageId: 'user-original', status: 'running' },
      snapshot: { runId: 'run-1', conversationId: 'conversation-1', status: 'running', latestSequence: 7,
        pendingApproval, partialMessage: { messageId: null, contentItems: [tool] } },
    };
    let resolveRecovery!: (value: typeof recovery) => void;
    const recoverRestoredRun = vi.fn(() => new Promise<typeof recovery>(resolve => { resolveRecovery = resolve; }));
    const continueRestoredRun = vi.fn((_snapshot, _handlers, options: { signal: AbortSignal }) => (
      new Promise<never>((_resolve, reject) => options.signal.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      }, { once: true }))
    ));
    const services = { runChatService: { findLatestActiveRun, recoverRun: recoverRestoredRun,
      continueRunFromRecovery: continueRestoredRun, waitForTerminalRun } };

    window.sessionStorage.setItem('gaia.pendingConversationRuns', JSON.stringify({
      'conversation-1': { conversationId: 'conversation-1', runId: 'run-1', createdAt: '2026-09-07T00:00:00Z',
        recoveryState: 'attached', pendingApproval: null },
    }));
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ServicesContext.Provider value={services as any}>
        <ConversationContext.Provider value={{ activeConversationId: 'conversation-1', markConversationActivity: vi.fn() } as any}>
          <SettingsContext.Provider value={{ settings: {} } as any}>
            <MessagesProvider><RunActivityProvider>{children}</RunActivityProvider></MessagesProvider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>
    );
    const { result } = renderHook(() => ({
      messages: React.useContext(MessagesContext)!, activity: React.useContext(RunActivityContext)!,
    }), { wrapper });

    await waitFor(() => expect(recoverRestoredRun).toHaveBeenCalledTimes(1));
    const loadHistory = () => act(() => result.current.messages.setMessages(new Map([['conversation-1', [
      { id: 'user-original', role: 'user', content: [{ type: 'text', text: 'Run delayed tool' }] },
    ]]])));

    if (responseOrder === 'history-first') loadHistory();

    await act(async () => resolveRecovery(recovery));

    if (responseOrder === 'recovery-first') loadHistory();

    await waitFor(() => expect(result.current.activity.pendingRuns.get('conversation-1')).toMatchObject({
      recoveryState: 'attached', pendingApproval,
    }));

    expect(result.current.messages.messages.get('conversation-1')!.flatMap(message => message.content)
      .filter(item => item.type === 'tool_invocation')).toEqual([tool]);
    expect(result.current.activity.isConversationWaiting('conversation-1')).toBe(true);
    expect(recoverRestoredRun).toHaveBeenCalledTimes(1);
    expect(findLatestActiveRun).not.toHaveBeenCalled();
    expect(continueRestoredRun).toHaveBeenCalledTimes(pendingApproval ? 0 : 1);

    if (!pendingApproval) {
      expect(continueRestoredRun).toHaveBeenCalledWith(expect.objectContaining({ latestSequence: 7 }),
        expect.any(Object), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    }
  });

  it('discovers a pending approval when a conversation opens without tab-local Run state', async () => {
    const pendingApproval = {
      approvalRequestId: 'approval-cold',
      checkpointId: 'checkpoint-cold',
      summary: 'Approve camera access',
      status: 'pending',
      createdAt: '2026-09-03T20:00:00.000Z',
      gatedToolCalls: [{
        providerCallId: 'call-cold',
        toolName: 'connected_device_start_stream',
        summary: 'Start camera stream',
        approvalCategory: 'connected_device_camera',
      }],
      completedToolCalls: [],
    };

    findLatestActiveRun.mockResolvedValue({
      id: 'run-cold',
      conversationId: 'conversation-1',
      status: 'running',
    });
    recoverRun.mockResolvedValue({
      finalStatus: 'running',
      run: {
        id: 'run-cold',
        conversationId: 'conversation-1',
        status: 'running',
      },
      snapshot: {
        runId: 'run-cold',
        conversationId: 'conversation-1',
        status: 'running',
        statusDetail: 'waiting_for_approval',
        latestSequence: 4,
        partialMessage: null,
        pendingApproval,
      },
      result: null,
    });
    hiddenState = true;

    render(
      <ServicesContext.Provider
        value={{
          runChatService: {
            findLatestActiveRun,
            recoverRun,
            continueRunFromRecovery,
            waitForTerminalRun,
          },
        } as any}
      >
        <ConversationContext.Provider
          value={{
            conversations: [],
            activeConversationId: 'conversation-1',
            setActiveConversation: vi.fn(),
            addConversation: vi.fn(),
            removeConversation: vi.fn(),
            updateConversation: vi.fn(),
            markConversationActivity: vi.fn(),
            markConversationRead: vi.fn().mockResolvedValue(undefined),
            isConversationActive: (id: string) => id === 'conversation-1',
            currentConversation: null,
            resetConversation: vi.fn(),
            startNewChat: vi.fn(),
            setConversationProject: vi.fn(),
          }}
        >
          <SettingsContext.Provider value={{ settings: { showIntermediateMessages: true } as any, setSettings: vi.fn() }}>
            <MessagesContext.Provider
              value={{
                messages: new Map([[
                  'conversation-1',
                  [{ id: 'message-1', role: 'user', content: [{ type: 'text', text: 'Start the camera' }] }],
                ]]),
                registerRealtimeMessageItem: vi.fn(),
                removeRealtimeMessageItem: vi.fn(),
                addUserMessage: vi.fn(),
                reconcileUserMessageIdentity: vi.fn(),
                associateRunWithMessages,
                addAssistantMessage: vi.fn(),
                completeStreamingAssistantMessage,
                setMessages: vi.fn(),
                addStreamingAssistantMessage,
                updateStreamingAssistantMessage,
                updateStreamingAssistantContentItem,
                removeStreamingFlagFromAssistantMessage: vi.fn(),
                markRunAssistantMessageIncomplete,
                updateStreamingAssistantReasoning,
              }}
            >
              <RunActivityProvider>
                <TestProbe />
              </RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('pending-approval').textContent).toContain('approval-cold');
    });

    expect(screen.getByTestId('recovery-state').textContent).toBe('detached');

    act(() => {
      hiddenState = false;
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('recovery-state').textContent).toBe('attached');
    });

    expect(findLatestActiveRun).toHaveBeenCalledWith('conversation-1', expect.objectContaining({
      signal: expect.any(AbortSignal),
    }));
    expect(recoverRun).toHaveBeenCalledWith('run-cold', expect.objectContaining({
      signal: expect.any(AbortSignal),
    }));
    expect(window.sessionStorage.getItem('gaia.pendingConversationRuns')).toContain('run-cold');
  });

  it('does not detach or recover runs when the document only becomes hidden', () => {
    const renderTree = (messages: Map<string, any[]>) => (
      <ServicesContext.Provider
        value={{
          runChatService: {
            findLatestActiveRun,
            recoverRun,
            continueRunFromRecovery,
            waitForTerminalRun,
          },
        } as any}
      >
        <ConversationContext.Provider
          value={{
            conversations: [],
            activeConversationId: 'conversation-1',
            setActiveConversation: vi.fn(),
            addConversation: vi.fn(),
            removeConversation: vi.fn(),
            updateConversation: vi.fn(),
            markConversationActivity: vi.fn(),
            markConversationRead: vi.fn().mockResolvedValue(undefined),
            isConversationActive: (id: string) => id === 'conversation-1',
            currentConversation: null,
            resetConversation: vi.fn(),
            startNewChat: vi.fn(),
            setConversationProject: vi.fn(),
          }}
        >
          <SettingsContext.Provider value={{ settings: { showIntermediateMessages: true } as any, setSettings: vi.fn() }}>
            <MessagesContext.Provider
              value={{
                messages,
                registerRealtimeMessageItem: vi.fn(),
                removeRealtimeMessageItem: vi.fn(),
                addUserMessage: vi.fn(),
                reconcileUserMessageIdentity: vi.fn(),
                associateRunWithMessages,
                addAssistantMessage: vi.fn(),
                completeStreamingAssistantMessage,
                setMessages: vi.fn(),
                addStreamingAssistantMessage,
                updateStreamingAssistantMessage,
                updateStreamingAssistantContentItem: vi.fn(),
                removeStreamingFlagFromAssistantMessage: vi.fn(),
                markRunAssistantMessageIncomplete,
                updateStreamingAssistantReasoning,
              }}
            >
              <RunActivityProvider>
                <TestProbe />
              </RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>
    );

    render(renderTree(new Map()));

    fireEvent.click(screen.getByText('register'));

    expect(screen.getByTestId('recovery-state').textContent).toBe('attached');

    hiddenState = true;
    document.dispatchEvent(new Event('visibilitychange'));

    expect(screen.getByTestId('recovery-state').textContent).toBe('attached');

    hiddenState = false;
    document.dispatchEvent(new Event('visibilitychange'));

    expect(screen.getByTestId('recovery-state').textContent).toBe('attached');
    expect(recoverRun).not.toHaveBeenCalled();
  });

  it('persists cancelling state until a terminal run event clears it', () => {
    const renderTree = () => (
      <ServicesContext.Provider
        value={{
          runChatService: {
            findLatestActiveRun,
            recoverRun,
            continueRunFromRecovery,
            waitForTerminalRun,
          },
        } as any}
      >
        <ConversationContext.Provider
          value={{
            conversations: [],
            activeConversationId: 'conversation-1',
            setActiveConversation: vi.fn(),
            addConversation: vi.fn(),
            removeConversation: vi.fn(),
            updateConversation: vi.fn(),
            markConversationActivity: vi.fn(),
            markConversationRead: vi.fn().mockResolvedValue(undefined),
            isConversationActive: (id: string) => id === 'conversation-1',
            currentConversation: null,
            resetConversation: vi.fn(),
            startNewChat: vi.fn(),
            setConversationProject: vi.fn(),
          }}
        >
          <SettingsContext.Provider value={{ settings: { showIntermediateMessages: true } as any, setSettings: vi.fn() }}>
            <MessagesContext.Provider
              value={{
                messages: new Map(),
                registerRealtimeMessageItem: vi.fn(),
                removeRealtimeMessageItem: vi.fn(),
                addUserMessage: vi.fn(),
                reconcileUserMessageIdentity: vi.fn(),
                associateRunWithMessages,
                addAssistantMessage: vi.fn(),
                completeStreamingAssistantMessage,
                setMessages: vi.fn(),
                addStreamingAssistantMessage,
                updateStreamingAssistantMessage,
                updateStreamingAssistantContentItem: vi.fn(),
                removeStreamingFlagFromAssistantMessage: vi.fn(),
                markRunAssistantMessageIncomplete,
                updateStreamingAssistantReasoning,
              }}
            >
              <RunActivityProvider>
                <TestProbe />
              </RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>
    );

    render(renderTree());

    fireEvent.click(screen.getByText('register'));
    fireEvent.click(screen.getByText('mark cancelling'));

    expect(screen.getByTestId('status-detail').textContent).toBe('cancelling');
    expect(window.sessionStorage.getItem('gaia.pendingConversationRuns')).toContain('"statusDetail":"cancelling"');
  });

  const renderRecoveredObserver = () => render(
    <ServicesContext.Provider value={{ runChatService: { findLatestActiveRun, recoverRun, continueRunFromRecovery, waitForTerminalRun } } as any}>
      <ConversationContext.Provider value={{ activeConversationId: 'conversation-1', markConversationActivity: vi.fn() } as any}>
        <SettingsContext.Provider value={{ settings: {} } as any}>
          <MessagesContext.Provider value={{ messages: new Map([['conversation-1', [{ id: 'user', role: 'user', content: [] }]]]),
            associateRunWithMessages, addStreamingAssistantMessage, updateStreamingAssistantMessage,
            updateStreamingAssistantContentItem, updateStreamingAssistantReasoning, completeStreamingAssistantMessage,
            markRunAssistantMessageIncomplete } as any}>
            <RunActivityProvider><TestProbe /></RunActivityProvider>
          </MessagesContext.Provider>
        </SettingsContext.Provider>
      </ConversationContext.Provider>
    </ServicesContext.Provider>,
  );

  it.each(['cancelling', 'waiting_for_budget', 'waiting_for_recovery'].flatMap(status => [[status, false], [status, true]] as const))('keeps recovered %s attached to terminal observation (cold=%s)', async (statusDetail, cold) => {
    const content = [{ type: 'text', contentItemId: 'partial', text: 'Completed work retained.' }];
    const snapshot = { runId: 'run-1', conversationId: 'conversation-1', status: 'running', statusDetail,
      latestSequence: 12, partialMessage: { messageId: 'partial-message', contentItems: content }, pendingApproval: null };

    recoverRun.mockResolvedValue({ run: { id: 'run-1', conversationId: 'conversation-1', status: 'running', statusDetail },
      snapshot, result: null, finalStatus: 'running' });
    let finishObservation!: (value: unknown) => void;

    continueRunFromRecovery.mockReturnValue(new Promise(resolve => { finishObservation = resolve; }));

    if (cold) findLatestActiveRun.mockResolvedValue({ id: 'run-1', conversationId: 'conversation-1', status: 'running' });
    else window.sessionStorage.setItem('gaia.pendingConversationRuns', JSON.stringify({ 'conversation-1': {
      conversationId: 'conversation-1', runId: 'run-1', createdAt: '2026-09-10T00:00:00Z', recoveryState: 'detached',
    } }));

    renderRecoveredObserver();
    await waitFor(() => expect(continueRunFromRecovery).toHaveBeenCalledOnce());

    expect(continueRunFromRecovery).toHaveBeenCalledWith(snapshot, expect.any(Object), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(screen.getByTestId('recovery-state')).toHaveTextContent('attached');

    if (statusDetail === 'cancelling') expect(screen.getByTestId('status-detail')).toHaveTextContent('cancelling');

    expect(window.sessionStorage.getItem('gaia.pendingConversationRuns')).toContain('run-1');
    await act(async () => finishObservation({ runId: 'run-1', conversationId: 'conversation-1', finalStatus: 'cancelled',
      resultMessageId: 'partial-message', content, result: { message: { id: 'partial-message', role: 'assistant', content } } }));
    await waitFor(() => expect(screen.getByTestId('recovery-state')).toHaveTextContent('missing'));

    expect(window.sessionStorage.getItem('gaia.pendingConversationRuns')).toBeNull();
    expect(completeStreamingAssistantMessage).toHaveBeenCalledWith(content, 'conversation-1', expect.objectContaining({ messageId: 'partial-message' }));
  });

  it.each(['completed', 'failed', 'cancelled'])('observes terminal %s after a cancelling snapshot retains a pending approval', async finalStatus => {
    const content = [{ type: 'text', text: 'Retained partial work.' }];
    const pendingApproval = { approvalRequestId: 'approval-cancelling', checkpointId: 'checkpoint', summary: 'Pending tool',
      status: 'pending', createdAt: '2026-09-10T00:00:00Z', gatedToolCalls: [] };
    const snapshot = { runId: 'run-1', conversationId: 'conversation-1', status: 'running', statusDetail: 'cancelling',
      latestSequence: 12, partialMessage: { messageId: 'partial-message', contentItems: content }, pendingApproval };

    recoverRun.mockResolvedValueOnce({ run: { id: 'run-1', status: 'running', statusDetail: 'cancelling' }, snapshot, finalStatus: 'running' });
    recoverRun.mockResolvedValue({ run: { id: 'run-1', conversationId: 'conversation-1', status: finalStatus, statusDetail: 'cancelling' },
      snapshot: { ...snapshot, status: finalStatus, pendingApproval: null }, finalStatus,
      result: { message: { id: 'partial-message', role: 'assistant', content } } });
    window.sessionStorage.setItem('gaia.pendingConversationRuns', JSON.stringify({ 'conversation-1': {
      conversationId: 'conversation-1', runId: 'run-1', createdAt: '2026-09-10T00:00:00Z', recoveryState: 'detached',
    } }));
    renderRecoveredObserver();
    await waitFor(() => expect(screen.getByTestId('pending-approval').textContent).toContain('approval-cancelling'));

    expect(screen.getByTestId('status-detail')).toHaveTextContent('cancelling');
    await waitFor(() => expect(screen.getByTestId('recovery-state')).toHaveTextContent('missing'), { timeout: 4000 });

    expect(continueRunFromRecovery).not.toHaveBeenCalled();
    expect(completeStreamingAssistantMessage).toHaveBeenCalledWith(content, 'conversation-1', expect.objectContaining({
      messageId: 'partial-message', ...(finalStatus === 'failed' ? { isIncomplete: true } : {}),
    }));
  });

  it('ignores a recovered cancellation result after the Run is replaced', async () => {
    const content = [{ type: 'text', text: 'Old work must not complete the replacement.' }];

    recoverRun.mockResolvedValue({ run: { id: 'run-1', status: 'running' }, finalStatus: 'running',
      snapshot: { runId: 'run-1', conversationId: 'conversation-1', status: 'running', statusDetail: 'cancelling', latestSequence: 4 } });
    let finish!: (value: unknown) => void;

    continueRunFromRecovery.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    window.sessionStorage.setItem('gaia.pendingConversationRuns', JSON.stringify({ 'conversation-1': {
      conversationId: 'conversation-1', runId: 'run-1', createdAt: '2026-09-10T00:00:00Z', recoveryState: 'detached',
    } }));
    renderRecoveredObserver();
    await waitFor(() => expect(continueRunFromRecovery).toHaveBeenCalledOnce());
    const signal = continueRunFromRecovery.mock.calls[0][2].signal as AbortSignal;

    fireEvent.click(screen.getByText('replace run'));

    expect(signal.aborted).toBe(true);
    const handlers = continueRunFromRecovery.mock.calls[0][1];

    await act(async () => {
      await handlers.onMessageDelta('Stale text', { contentItemId: 'stale' }, 5);
      await handlers.onMessageCompleted({ message: { id: 'old-message', role: 'assistant', content } });
      await handlers.onToolInvocationUpdated({ type: 'tool_invocation', functionName: 'stale_tool' }, {}, 6);
    });
    await act(async () => finish({ runId: 'run-1', conversationId: 'conversation-1', finalStatus: 'cancelled', content,
      result: { message: { id: 'old-message', role: 'assistant', content } } }));

    expect(screen.getByTestId('pending-run-id')).toHaveTextContent('replacement-run');
    expect(updateStreamingAssistantMessage).not.toHaveBeenCalled();
    expect(updateStreamingAssistantContentItem).not.toHaveBeenCalled();
    expect(completeStreamingAssistantMessage).not.toHaveBeenCalled();
  });

  it('restores pending approval with completed context after page restore', async () => {
    const pendingApproval = {
      approvalRequestId: 'approval-1',
      checkpointId: 'checkpoint-1',
      summary: 'Approve tool action',
      status: 'pending',
      createdAt: '2026-04-28T00:00:00.000Z',
      gatedToolCalls: [
        {
          providerCallId: 'call-gated',
          toolName: 'write_ticket',
          toolArgumentsHash: 'hash-gated',
          summary: 'Create ticket',
          approvalCategory: 'external_write',
        },
      ],
      completedToolCalls: [
        {
          providerCallId: 'call-safe',
          toolName: 'lookup_ticket',
          executionStatus: 'succeeded',
          outputPreview: { found: true },
        },
      ],
    };

    recoverRun.mockResolvedValue({
      run: {
        id: 'run-1',
        conversationId: 'conversation-1',
        status: 'running',
        resultMessageId: null,
        errorMessage: null,
      },
      snapshot: {
        runId: 'run-1',
        conversationId: 'conversation-1',
        status: 'running',
        latestSequence: 12,
        partialMessage: {
          messageId: null,
          contentItems: [
            { type: 'intermediate_text', contentItemId: 'msg-1', text: 'Checking context first.' },
            { type: 'tool_invocation', toolInvocationId: 'tool-1', toolId: 'lookup', functionName: 'lookup_ticket', status: 'completed' },
            { type: 'tool_invocation', toolInvocationId: 'tool-2', toolId: 'write', functionName: 'write_ticket', status: 'requires_approval' },
            { type: 'text', contentItemId: 'gaia_text_1', text: 'Need approval' },
          ],
        },
        resultMessageId: null,
        errorMessage: null,
        pendingApproval,
      },
      result: null,
      finalStatus: 'running',
    });

    const renderTree = (messages: Map<string, any[]>) => (
      <ServicesContext.Provider
        value={{
          runChatService: {
            findLatestActiveRun,
            recoverRun,
            continueRunFromRecovery,
            waitForTerminalRun,
          },
        } as any}
      >
        <ConversationContext.Provider
          value={{
            conversations: [],
            activeConversationId: 'conversation-1',
            setActiveConversation: vi.fn(),
            addConversation: vi.fn(),
            removeConversation: vi.fn(),
            updateConversation: vi.fn(),
            markConversationActivity: vi.fn(),
            markConversationRead: vi.fn().mockResolvedValue(undefined),
            isConversationActive: (id: string) => id === 'conversation-1',
            currentConversation: null,
            resetConversation: vi.fn(),
            startNewChat: vi.fn(),
            setConversationProject: vi.fn(),
          }}
        >
          <SettingsContext.Provider value={{ settings: { showIntermediateMessages: true } as any, setSettings: vi.fn() }}>
            <MessagesContext.Provider
              value={{
                messages,
                registerRealtimeMessageItem: vi.fn(),
                removeRealtimeMessageItem: vi.fn(),
                addUserMessage: vi.fn(),
                reconcileUserMessageIdentity: vi.fn(),
                associateRunWithMessages,
                addAssistantMessage: vi.fn(),
                completeStreamingAssistantMessage,
                setMessages: vi.fn(),
                addStreamingAssistantMessage,
                updateStreamingAssistantMessage,
                updateStreamingAssistantContentItem,
                removeStreamingFlagFromAssistantMessage: vi.fn(),
                markRunAssistantMessageIncomplete,
                updateStreamingAssistantReasoning,
              }}
            >
              <RunActivityProvider>
                <TestProbe />
              </RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>
    );

    const { rerender } = render(renderTree(new Map()));

    fireEvent.click(screen.getByText('register'));
    const pageShowEvent = new Event('pageshow') as PageTransitionEvent;

    Object.defineProperty(pageShowEvent, 'persisted', { value: true });
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(pageShowEvent);
    });

    await waitFor(() => {
      expect(recoverRun).toHaveBeenCalledWith('run-1', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });

    expect(addStreamingAssistantMessage).not.toHaveBeenCalled();

    rerender(renderTree(new Map([
      ['conversation-1', [{ id: 'message-1', role: 'user', content: [{ type: 'text', text: 'Start' }] }]],
    ])));

    await waitFor(() => {
      expect(JSON.parse(screen.getByTestId('pending-approval').textContent ?? 'null')).toEqual(pendingApproval);
    });

    expect(recoverRun).toHaveBeenCalledTimes(1);
    expect(continueRunFromRecovery).not.toHaveBeenCalled();
    expect(addStreamingAssistantMessage).toHaveBeenCalledWith('conversation-1');
    expect(updateStreamingAssistantContentItem).toHaveBeenCalledWith('conversation-1', { type: 'intermediate_text', contentItemId: 'msg-1', text: 'Checking context first.' });
    expect(updateStreamingAssistantContentItem).toHaveBeenCalledWith('conversation-1', { type: 'tool_invocation', toolInvocationId: 'tool-1', toolId: 'lookup', functionName: 'lookup_ticket', status: 'completed' });
    expect(updateStreamingAssistantContentItem).toHaveBeenCalledWith('conversation-1', { type: 'tool_invocation', toolInvocationId: 'tool-2', toolId: 'write', functionName: 'write_ticket', status: 'requires_approval' });
    expect(updateStreamingAssistantMessage).toHaveBeenCalledWith('conversation-1', 'Need approval', { contentType: 'text', contentItemId: 'gaia_text_1' });
  });

  it('does not hydrate or continue terminal recovery when loaded history already has the assistant output', async () => {
    recoverRun.mockResolvedValue({
      run: {
        id: 'run-1',
        conversationId: 'conversation-1',
        status: 'completed',
        resultMessageId: null,
        errorMessage: null,
      },
      snapshot: {
        runId: 'run-1',
        conversationId: 'conversation-1',
        status: 'completed',
        latestSequence: 20,
        partialMessage: {
          messageId: null,
          contentItems: [
            { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Checking the tools.' },
            { type: 'text', contentItemId: 'gaia_text_1', text: 'Done sequentially.' },
          ],
        },
        resultMessageId: null,
        errorMessage: null,
        pendingApproval: null,
      },
      result: null,
      finalStatus: 'completed',
    });

    const renderTree = (messages: Map<string, any[]>) => (
      <ServicesContext.Provider
        value={{
          runChatService: {
            findLatestActiveRun,
            recoverRun,
            continueRunFromRecovery,
            waitForTerminalRun,
          },
        } as any}
      >
        <ConversationContext.Provider
          value={{
            conversations: [],
            activeConversationId: 'conversation-1',
            setActiveConversation: vi.fn(),
            addConversation: vi.fn(),
            removeConversation: vi.fn(),
            updateConversation: vi.fn(),
            markConversationActivity: vi.fn(),
            markConversationRead: vi.fn().mockResolvedValue(undefined),
            isConversationActive: (id: string) => id === 'conversation-1',
            currentConversation: null,
            resetConversation: vi.fn(),
            startNewChat: vi.fn(),
            setConversationProject: vi.fn(),
          }}
        >
          <SettingsContext.Provider value={{ settings: { showIntermediateMessages: true } as any, setSettings: vi.fn() }}>
            <MessagesContext.Provider
              value={{
                messages,
                registerRealtimeMessageItem: vi.fn(),
                removeRealtimeMessageItem: vi.fn(),
                addUserMessage: vi.fn(),
                reconcileUserMessageIdentity: vi.fn(),
                associateRunWithMessages,
                addAssistantMessage: vi.fn(),
                completeStreamingAssistantMessage,
                setMessages: vi.fn(),
                addStreamingAssistantMessage,
                updateStreamingAssistantMessage,
                updateStreamingAssistantContentItem,
                removeStreamingFlagFromAssistantMessage: vi.fn(),
                markRunAssistantMessageIncomplete,
                updateStreamingAssistantReasoning,
              }}
            >
              <RunActivityProvider>
                <TestProbe />
              </RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>
    );

    render(renderTree(new Map([
      ['conversation-1', [
        { id: 'user-message-1', role: 'user', content: [{ type: 'text', text: 'again' }] },
        {
          id: 'assistant-message-1',
          role: 'assistant',
          isStreaming: false,
          content: [
            { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Checking the tools.' },
            { type: 'text', contentItemId: 'gaia_text_1', text: 'Done sequentially.' },
          ],
        },
      ]],
    ])));

    fireEvent.click(screen.getByText('register'));
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('pageshow'));
    });

    await waitFor(() => {
      expect(recoverRun).toHaveBeenCalledWith('run-1', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });
    await waitFor(() => {
      expect(screen.getByTestId('recovery-state').textContent).toBe('missing');
    });

    expect(addStreamingAssistantMessage).not.toHaveBeenCalled();
    expect(updateStreamingAssistantMessage).not.toHaveBeenCalled();
    expect(updateStreamingAssistantContentItem).not.toHaveBeenCalled();
    expect(continueRunFromRecovery).not.toHaveBeenCalled();
  });

  it('streams recovered reasoning deltas into keyed content items', async () => {
    recoverRun.mockResolvedValue({
      run: {
        id: 'run-1',
        conversationId: 'conversation-1',
        status: 'running',
        resultMessageId: null,
        errorMessage: null,
      },
      snapshot: {
        runId: 'run-1',
        conversationId: 'conversation-1',
        status: 'running',
        latestSequence: 10,
        partialMessage: {
          messageId: null,
          contentItems: [],
        },
        resultMessageId: null,
        errorMessage: null,
        pendingApproval: null,
      },
      result: null,
      finalStatus: 'running',
    });
    continueRunFromRecovery.mockImplementation(async (_snapshot, handlers) => {
      await handlers.onReasoningDelta?.('First', { contentItemId: 'gaia_reasoning_1' }, 11);
      await handlers.onReasoningDelta?.(' block', { contentItemId: 'gaia_reasoning_1' }, 12);

      return {
        runId: 'run-1',
        conversationId: 'conversation-1',
        resultMessageId: null,
        content: [],
        text: '',
        reasoningText: '',
        finalStatus: 'waiting_for_approval',
        result: null,
      };
    });

    const renderTree = (messages: Map<string, any[]>) => (
      <ServicesContext.Provider
        value={{
          runChatService: {
            findLatestActiveRun,
            recoverRun,
            continueRunFromRecovery,
            waitForTerminalRun,
          },
        } as any}
      >
        <ConversationContext.Provider
          value={{
            conversations: [],
            activeConversationId: 'conversation-1',
            setActiveConversation: vi.fn(),
            addConversation: vi.fn(),
            removeConversation: vi.fn(),
            updateConversation: vi.fn(),
            markConversationActivity: vi.fn(),
            markConversationRead: vi.fn().mockResolvedValue(undefined),
            isConversationActive: (id: string) => id === 'conversation-1',
            currentConversation: null,
            resetConversation: vi.fn(),
            startNewChat: vi.fn(),
            setConversationProject: vi.fn(),
          }}
        >
          <SettingsContext.Provider value={{ settings: { showIntermediateMessages: true, showReasoningText: true } as any, setSettings: vi.fn() }}>
            <MessagesContext.Provider
              value={{
                messages,
                registerRealtimeMessageItem: vi.fn(),
                removeRealtimeMessageItem: vi.fn(),
                addUserMessage: vi.fn(),
                reconcileUserMessageIdentity: vi.fn(),
                associateRunWithMessages,
                addAssistantMessage: vi.fn(),
                completeStreamingAssistantMessage,
                setMessages: vi.fn(),
                addStreamingAssistantMessage,
                updateStreamingAssistantMessage,
                updateStreamingAssistantContentItem,
                removeStreamingFlagFromAssistantMessage: vi.fn(),
                markRunAssistantMessageIncomplete,
                updateStreamingAssistantReasoning,
              }}
            >
              <RunActivityProvider>
                <TestProbe />
              </RunActivityProvider>
            </MessagesContext.Provider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>
    );

    render(renderTree(new Map([
      ['conversation-1', [{ id: 'user-message-1', role: 'user', content: [{ type: 'text', text: 'again' }] }]],
    ])));

    fireEvent.click(screen.getByText('register'));
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('pageshow'));
    });

    await waitFor(() => {
      expect(updateStreamingAssistantContentItem).toHaveBeenLastCalledWith(
        'conversation-1',
        { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'First block' },
        { receivedSequence: 12 },
      );
    });

    expect(updateStreamingAssistantReasoning).not.toHaveBeenCalled();
  });
});
