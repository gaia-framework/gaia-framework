import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ChatPage from './ChatPage';
import { ConversationContext } from '../../contexts/ConversationContext';
import { MessagesProvider } from '../../contexts/MessagesProvider';
import { MessagesContext } from '../../contexts/MessagesContext';
import { RunActivityProvider } from '../../contexts/RunActivityProvider';
import { RunActivityContext } from '../../contexts/RunActivityContext';
import { ServicesContext, type ServicesContextValue } from '../../contexts/ServicesContext';
import { SettingsContext } from '../../contexts/SettingsContext';
import type { ChatMessage } from '../../types';
import ToolInvocationContent from '../../components/Chat/Tools/ToolInvocationContent';
import type { RunChatStreamHandlers, RunChatStreamResponse } from '../../services/RunChatService';

// This suite owns parent-chat behavior; shared inspector behavior has its own tests.
vi.mock('../../components/Chat/Subagents/ConversationSubagents', () => ({
  ConversationSubagents: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../../components/Chat/InputArea/InputArea', () => ({ default: () => null }));
vi.mock('../../components/Chat/Voice/ConversationVoiceCall', () => ({ ConversationVoiceCall: () => null }));
vi.mock('../../components/Chat/Subagents/SubagentsPanel', () => ({ SubagentsPanel: () => null }));
vi.mock('../../components/Chat/Messages/Message', () => ({
  default: ({ message }: { message: ChatMessage }) => message.content.map(item => item.type === 'tool_invocation'
    ? <ToolInvocationContent key={item.toolInvocationId} item={item} fallbackId={item.toolInvocationId} /> : null),
}));

describe('acknowledged approval recovery', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  });

  it('settles two approvals on the same Run with stable tool rows and unique continuation message identities', async () => {
    const firstApproval = { approvalRequestId: 'approval-1', checkpointId: 'checkpoint-1', summary: 'Approve first action',
      status: 'pending' as const, createdAt: '2026-09-07T00:00:00Z',
      gatedToolCalls: [{ providerCallId: 'provider-first', toolName: 'first_action', summary: 'First action' }] };
    const secondApproval = { ...firstApproval, approvalRequestId: 'approval-2', checkpointId: 'checkpoint-2', summary: 'Approve second action',
      gatedToolCalls: [{ providerCallId: 'provider-second', toolName: 'second_action', summary: 'Second action' }],
      completedToolCalls: [{ providerCallId: 'provider-first', toolName: 'first_action', executionStatus: 'succeeded' as const, outputPreview: { step: 1 } }] };
    const firstTool = { type: 'tool_invocation' as const, toolInvocationId: 'first-tool', contentItemId: 'first-content',
      toolId: 'first-action', functionName: 'first_action', status: 'requires_approval' as const, pendingApproval: firstApproval,
      displayArguments: { value: { step: 1 }, redactions: [], collapsed: [] } };
    const secondTool = { ...firstTool, toolInvocationId: 'second-tool', contentItemId: 'second-content', toolId: 'second-action',
      functionName: 'second_action', pendingApproval: secondApproval,
      displayArguments: { value: { step: 2 }, redactions: [], collapsed: [] } };
    const firstCompleted = { ...firstTool, status: 'completed' as const, pendingApproval: undefined };
    const secondCompleted = { ...secondTool, status: 'completed' as const, pendingApproval: undefined };
    const firstMessage = { id: 'continuation-1', sequence: 2, role: 'assistant', content: [firstCompleted,
      { type: 'text' as const, contentItemId: 'first-text', text: 'First continuation complete.' }] };
    const secondMessage = { id: 'continuation-2', sequence: 3, role: 'assistant', content: [firstCompleted, secondCompleted,
      { type: 'text' as const, contentItemId: 'second-text', text: 'Second continuation complete.' }] };
    const recovery = { finalStatus: 'running', result: null,
      run: { id: 'run-1', conversationId: 'conversation-1', triggerMessageId: 'user-original', status: 'running' },
      snapshot: { runId: 'run-1', conversationId: 'conversation-1', status: 'running', latestSequence: 4,
        pendingApproval: firstApproval, partialMessage: { messageId: null, contentItems: [firstTool] } },
    };
    const continuations: Array<{ handlers: RunChatStreamHandlers; finish: (response: RunChatStreamResponse) => void }> = [];
    const runChatService = {
      findLatestActiveRun: vi.fn().mockResolvedValue(null),
      recoverRun: vi.fn().mockResolvedValueOnce(recovery)
        .mockResolvedValueOnce({ ...recovery, snapshot: { ...recovery.snapshot, latestSequence: 7, pendingApproval: null,
          partialMessage: { messageId: 'continuation-1', contentItems: [{ ...firstTool, status: 'executing', pendingApproval: undefined }] } } })
        .mockResolvedValueOnce({ ...recovery, snapshot: { ...recovery.snapshot, latestSequence: 15, pendingApproval: null,
          partialMessage: { messageId: 'continuation-2', contentItems: [firstCompleted, { ...secondTool, status: 'executing', pendingApproval: undefined }] } } }),
      approveRunApproval: vi.fn().mockResolvedValue(undefined), rejectRunApproval: vi.fn(),
      continueRunFromRecovery: vi.fn((_snapshot, handlers: RunChatStreamHandlers) => new Promise<RunChatStreamResponse>(finish => {
        continuations.push({ handlers, finish });
      })),
    };
    const services = { runChatService, messageService: { getMessagesByConversationId: vi.fn().mockResolvedValue([
      { id: 'user-original', sequence: 1, role: 'user', content: [{ type: 'text', text: 'Run both actions' }] },
    ]) } };
    let state!: { messages: NonNullable<React.ContextType<typeof MessagesContext>>; activity: NonNullable<React.ContextType<typeof RunActivityContext>> };
    const StateProbe = () => {
      state = { messages: React.useContext(MessagesContext)!, activity: React.useContext(RunActivityContext)! };
      return null;
    };
    window.sessionStorage.setItem('gaia.pendingConversationRuns', JSON.stringify({
      'conversation-1': { conversationId: 'conversation-1', runId: 'run-1', createdAt: firstApproval.createdAt,
        recoveryState: 'attached', pendingApproval: firstApproval },
    }));
    const view = render(
      <ServicesContext.Provider value={services as unknown as ServicesContextValue}>
        <ConversationContext.Provider value={{ activeConversationId: 'conversation-1', currentConversation: null,
          markConversationActivity: vi.fn(), markConversationRead: vi.fn() } as unknown as React.ContextType<typeof ConversationContext>}>
          <SettingsContext.Provider value={{ settings: {} } as React.ContextType<typeof SettingsContext>}>
            <MessagesProvider><RunActivityProvider><StateProbe /><ChatPage /></RunActivityProvider></MessagesProvider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>,
    );
    const getMessages = () => state.messages.messages.get('conversation-1') ?? [];
    const getTools = () => getMessages().flatMap(message => message.content).filter(item => item.type === 'tool_invocation');
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(continuations).toHaveLength(1));
    await act(async () => {
      await continuations[0].handlers.onMessageCompleted?.({ message: firstMessage });
      await continuations[0].handlers.onToolInvocationUpdated?.(secondTool, secondTool);
      await continuations[0].handlers.onApprovalRequired?.(secondApproval, secondApproval);
      continuations[0].finish({ runId: 'run-1', conversationId: 'conversation-1', finalStatus: 'waiting_for_approval',
        content: [], text: '', reasoningText: '', result: null, pendingApproval: secondApproval });
    });
    expect(getTools()).toEqual([firstCompleted, secondTool]);
    expect(state.activity.pendingRuns.get('conversation-1')?.pendingApproval?.approvalRequestId).toBe('approval-2');
    expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
    expect(screen.queryByText('Approve first action')).toBeNull();
    expect(getMessages().filter(message => message.id === 'continuation-1')).toHaveLength(1);

    await act(async () => {
      await continuations[0].handlers.onApprovalApproved?.({ approvalRequestId: 'approval-1' });
      await continuations[0].handlers.onToolInvocationUpdated?.(firstTool, firstTool);
      await continuations[0].handlers.onMessageCompleted?.({ message: firstMessage });
    });
    expect(state.activity.pendingRuns.get('conversation-1')?.pendingApproval?.approvalRequestId).toBe('approval-2');
    expect(screen.queryByText('Approve first action')).toBeNull();
    expect(getTools()).toEqual([firstCompleted, secondTool]);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(continuations).toHaveLength(2));
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByText('Approve second action')).toBeNull();
    await act(async () => {
      await continuations[1].handlers.onMessageCompleted?.({ message: secondMessage });
      await continuations[1].handlers.onMessageCompleted?.({ message: secondMessage });
      continuations[1].finish({ runId: 'run-1', conversationId: 'conversation-1', finalStatus: 'completed',
        resultMessageId: secondMessage.id, content: secondMessage.content, text: 'Second continuation complete.', reasoningText: '',
        result: { runId: 'run-1', status: 'completed', message: secondMessage } });
    });
    expect(getTools()).toEqual([firstCompleted, secondCompleted]);
    expect(getMessages().filter(message => message.role === 'assistant').map(message => message.id)).toEqual(['continuation-1', 'continuation-2']);
    expect(getMessages().flatMap(message => message.content).flatMap(item => item.type === 'text' ? [item.text] : []))
      .toEqual(['Run both actions', 'First continuation complete.', 'Second continuation complete.']);
    expect(view.container.querySelectorAll('.tool-invocation')).toHaveLength(2);
    expect(view.container.querySelectorAll('.approval-message')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
    expect(state.activity.pendingRuns.has('conversation-1')).toBe(false);
    expect(runChatService.approveRunApproval.mock.calls).toEqual([['run-1', 'approval-1'], ['run-1', 'approval-2']]);
    expect(runChatService.rejectRunApproval).not.toHaveBeenCalled();
  });

  it.each([true, false].flatMap(showRunStatusAndDuration => (['recovery', 'stream'] as const)
    .map(failure => ({ showRunStatusAndDuration, failure }))))('keeps Approved and recovery actions after ACK and $failure failure (Run status shown=$showRunStatusAndDuration)', async ({ showRunStatusAndDuration, failure }) => {
    const approval = { approvalRequestId: 'approval-1', checkpointId: 'checkpoint-1', summary: 'Approve delayed tool',
      status: 'pending' as const, createdAt: '2026-09-07T00:00:00Z',
      gatedToolCalls: [{ providerCallId: 'delayed-call', toolName: 'delayed_tool', summary: 'Run delayed tool' }] };
    const tool = { type: 'tool_invocation' as const, toolInvocationId: 'original-tool', contentItemId: 'original-content',
      toolId: 'delayed-tool', functionName: 'delayed_tool', status: 'requires_approval' as const,
      displayArguments: { value: { fixture: 'browser-recovery-failure' }, redactions: [], collapsed: [] } };
    const history: ChatMessage[] = [{ id: 'user-original', role: 'user', content: [{ type: 'text', text: 'Run delayed tool' }] }];
    const recovery = { finalStatus: 'running', result: null,
      run: { id: 'run-1', conversationId: 'conversation-1', triggerMessageId: 'user-original', status: 'running' },
      snapshot: { runId: 'run-1', conversationId: 'conversation-1', status: 'running', latestSequence: 7,
        pendingApproval: null, partialMessage: { messageId: null, contentItems: [tool] } },
    };
    const runChatService = {
      findLatestActiveRun: vi.fn().mockResolvedValue(null),
      recoverRun: vi.fn().mockResolvedValueOnce({ ...recovery, snapshot: { ...recovery.snapshot, pendingApproval: approval } })
        .mockRejectedValue(new Error('Recovery unavailable')),
      approveRunApproval: vi.fn().mockResolvedValue(undefined),
      rejectRunApproval: vi.fn(),
      continueRunFromRecovery: vi.fn().mockRejectedValue(new Error('Stream unavailable')),
      waitForTerminalRun: vi.fn().mockRejectedValue(new Error('Recovery unavailable')),
    };
    const services = { runChatService, messageService: { getMessagesByConversationId: vi.fn().mockResolvedValue(history) } };
    window.sessionStorage.setItem('gaia.pendingConversationRuns', JSON.stringify({
      'conversation-1': { conversationId: 'conversation-1', runId: 'run-1', createdAt: approval.createdAt,
        recoveryState: 'attached', pendingApproval: approval },
    }));
    const view = render(
      <ServicesContext.Provider value={services as unknown as ServicesContextValue}>
        <ConversationContext.Provider value={{ activeConversationId: 'conversation-1', currentConversation: null,
          markConversationActivity: vi.fn(), markConversationRead: vi.fn() } as unknown as React.ContextType<typeof ConversationContext>}>
          <SettingsContext.Provider value={{ settings: { showRunStatusAndDuration } } as React.ContextType<typeof SettingsContext>}>
            <MessagesProvider><RunActivityProvider><ChatPage /></RunActivityProvider></MessagesProvider>
          </SettingsContext.Provider>
        </ConversationContext.Provider>
      </ServicesContext.Provider>,
    );
    await screen.findByRole('button', { name: 'Approve' });
    fireEvent.click(screen.getByRole('button', { name: 'Show tool details' }));
    expect(screen.getByRole('button', { name: 'Hide tool details' })).toHaveAttribute('aria-expanded', 'true');
    if (failure === 'stream') runChatService.recoverRun.mockResolvedValueOnce(recovery);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByText('Approved');
    const reconnect = await screen.findByRole('button', { name: 'Reconnect' });
    await waitFor(() => expect(runChatService.recoverRun.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(view.container.querySelectorAll('.tool-invocation')).toHaveLength(1);
    expect(screen.queryByText('Needs approval')).toBeNull();
    expect(screen.queryByText('Running')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Hide tool details' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('browser-recovery-failure')).toBeInTheDocument();
    expect(runChatService.approveRunApproval).toHaveBeenCalledTimes(1);
    expect(runChatService.continueRunFromRecovery).toHaveBeenCalledTimes(failure === 'stream' ? 1 : 0);

    const callsBeforeRetry = runChatService.recoverRun.mock.calls.length;
    let failRecovery!: (error: Error) => void;
    runChatService.recoverRun.mockReturnValueOnce(new Promise((_resolve, reject) => { failRecovery = reject; }));
    fireEvent.click(reconnect);
    fireEvent.click(reconnect);
    expect(runChatService.recoverRun).toHaveBeenCalledTimes(callsBeforeRetry + 1);
    expect(screen.getByRole('button', { name: 'Reconnecting...' })).toBeDisabled();
    await act(async () => failRecovery(new Error('Still unavailable')));
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
    expect(runChatService.approveRunApproval).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Approved')).toBeInTheDocument();

    runChatService.recoverRun.mockResolvedValueOnce({ ...recovery,
      snapshot: { ...recovery.snapshot, partialMessage: { messageId: null, contentItems: [{ ...tool, status: 'executing' }] } },
    });
    runChatService.continueRunFromRecovery.mockImplementation((_snapshot, _handlers, options: { signal: AbortSignal }) => (
      new Promise<never>((_resolve, reject) => options.signal.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      }, { once: true }))
    ));
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await screen.findByText('Running');
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(view.container.querySelectorAll('.tool-invocation')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Hide tool details' })).toHaveAttribute('aria-expanded', 'true');
    expect(runChatService.approveRunApproval).toHaveBeenCalledTimes(1);
  });
});
