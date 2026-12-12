import React from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import { MessagesContext } from './MessagesContext';
import { MessagesProvider } from './MessagesProvider';

describe('Optimistic Run rendering identity', () => {
  it.each(['text', 'content'])('clears earlier metadata when a realtime %s update rebinds the row', kind => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const timeline = { sessionId: 'call', entryId: 'entry', timelineItemId: 'item' };

    act(() => result.current.completeStreamingAssistantMessage([{ type: 'text', text: 'Earlier answer' }], 'chat', {
      ...timeline, messageId: 'previous', webSources: { version: 1, entries: [] },
      voice: { sessionId: 'call', kind: 'task_result', taskId: 'old-task' },
    }));
    act(() => {
      const options = { ...timeline, messageId: 'next' };

      if (kind === 'text') result.current.updateStreamingAssistantMessage('chat', 'New answer', options);
      else result.current.updateStreamingAssistantContentItem('chat', { type: 'text', text: 'New answer' }, options);
    });

    const messages = result.current.messages.get('chat')!;

    expect(messages).toHaveLength(1);
    expect(messages[0].id).toBe('next');
    expect(messages[0].webSources).toBeUndefined();
    expect(messages[0].voice).toBeUndefined();
  });

  it('retains same-ID sources and voice during sparse replay and accepts an empty source-only update', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const timeline = { sessionId: 'call', entryId: 'entry', timelineItemId: 'item', messageId: 'saved' };
    const webSources = { version: 1 as const, entries: [{ sourceRef: 'source', toolInvocationId: 'lookup', url: 'https://example.com',
        observedKind: 'extracted_page' as const, observedAt: '2026-10-20T12:00:00Z', citedInAnswer: true }] };
    const voice = { sessionId: 'call', kind: 'task_result' as const };
    const content = [{ type: 'text' as const, text: 'Answer' }];

    act(() => result.current.completeStreamingAssistantMessage(content, 'chat', { ...timeline, webSources, voice }));
    act(() => result.current.updateStreamingAssistantMessage('chat', 'Answer', timeline));
    act(() => result.current.completeStreamingAssistantMessage(content, 'chat', timeline));

    expect(result.current.messages.get('chat')![0]).toMatchObject({ webSources, voice });
    act(() => result.current.completeStreamingAssistantMessage([], 'chat', { ...timeline, webSources: { version: 1, entries: [] } }));

    expect(result.current.messages.get('chat')![0]).toMatchObject({ webSources: { version: 1, entries: [] }, voice, content });
  });

  it('clears message-bound sources and voice when a realtime row is rebound to a different saved message', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const timeline = { sessionId: 'call', entryId: 'entry', timelineItemId: 'item' };
    const content = [{ type: 'text' as const, contentItemId: 'answer', text: 'Answer' }];

    act(() => result.current.completeStreamingAssistantMessage(content, 'chat', { ...timeline, messageId: 'previous',
      webSources: { version: 1, entries: [] }, voice: { sessionId: 'call', kind: 'task_result', taskId: 'old-task' } }));
    act(() => result.current.completeStreamingAssistantMessage(content, 'chat', { ...timeline, messageId: 'next' }));

    expect(result.current.messages.get('chat')).toHaveLength(1);
    expect(result.current.messages.get('chat')![0].id).toBe('next');
    expect(result.current.messages.get('chat')![0].webSources).toBeUndefined();
    expect(result.current.messages.get('chat')![0].voice).toBeUndefined();
  });

  it('retains a completed source-only row after hidden tool content is removed', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const webSources = { version: 1 as const, entries: [{ sourceRef: 'saved', toolInvocationId: 'lookup', url: 'https://example.com',
        observedKind: 'search_result' as const, observedAt: '2026-10-20T12:00:00Z', citedInAnswer: false }] };

    act(() => result.current.addStreamingAssistantMessage('chat'));
    act(() => result.current.completeStreamingAssistantMessage([], 'chat', { messageId: 'saved', webSources }));

    expect(result.current.messages.get('chat')).toMatchObject([{ id: 'saved', isStreaming: false, webSources }]);
  });

  it('adds authoritative saved sources after provisional completion and retains them through sparse replay', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const content = [{ type: 'text' as const, contentItemId: 'answer', text: 'Saved answer' }];
    const webSources = { version: 1 as const, entries: [{ sourceRef: 'source', toolInvocationId: 'lookup', url: 'https://example.com',
        observedKind: 'search_result' as const, observedAt: '2026-10-20T12:00:00Z', citedInAnswer: true }] };

    act(() => result.current.addStreamingAssistantMessage('chat'));
    act(() => result.current.completeStreamingAssistantMessage(content, 'chat', { messageId: 'saved' }));
    act(() => result.current.completeStreamingAssistantMessage(content, 'chat', { messageId: 'saved', webSources }));
    act(() => result.current.completeStreamingAssistantMessage(content, 'chat', { messageId: 'saved' }));

    expect(result.current.messages.get('chat')).toHaveLength(1);
    expect(result.current.messages.get('chat')![0].webSources).toEqual(webSources);
  });

  it('attaches terminal sources only to the matching saved message while another run streams', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const content = [{ type: 'text' as const, contentItemId: 'answer', text: 'Same answer' }];
    const webSources = { version: 1 as const, entries: [] };

    act(() => result.current.setMessages(new Map([['chat', [
      { id: 'first', runId: 'run-1', role: 'assistant', content },
      { id: 'second', runId: 'run-2', role: 'assistant', content, isStreaming: true },
    ]]])));
    act(() => result.current.completeStreamingAssistantMessage(content, 'chat', { messageId: 'first', webSources }));

    const messages = result.current.messages.get('chat')!;

    expect(messages).toHaveLength(2);
    expect(messages[0].webSources).toEqual(webSources);
    expect(messages[1]).toMatchObject({ id: 'second', isStreaming: true });
    expect(messages[1].webSources).toBeUndefined();
  });

  it('does not promote another run streaming row when a saved completion is first observed', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const content = [{ type: 'text' as const, contentItemId: 'answer', text: 'Same answer' }];
    const webSources = { version: 1 as const, entries: [] };

    act(() => result.current.setMessages(new Map([['chat', [
      { runId: 'run-2', role: 'assistant', content, isStreaming: true },
    ]]])));
    act(() => result.current.completeStreamingAssistantMessage(content, 'chat', { messageId: 'first', runId: 'run-1', webSources }));

    const messages = result.current.messages.get('chat')!;

    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ runId: 'run-2', isStreaming: true });
    expect(messages[0].webSources).toBeUndefined();
    expect(messages[1]).toMatchObject({ id: 'first', runId: 'run-1', webSources });
  });

  it('keeps distinct correction invocations separate when content aliases match', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const original = {
      type: 'tool_invocation' as const,
      toolInvocationId: 'original',
      contentItemId: 'shared',
      toolId: 'email',
      functionName: 'send_email',
      status: 'requires_approval' as const,
      pendingApproval: realtimePendingApproval
    };
    const correction = {
      ...original,
      toolInvocationId: 'correction'
    };

    act(() => result.current.setMessages(new Map([['chat', [{
      id: 'original-row',
      role: 'assistant',
      content: [original]
    },
    {
      id: 'correction-user',
      role: 'user',
      content: [{ type: 'text', text: 'Change that request' }]
    }]]])));
    act(() => result.current.addStreamingAssistantMessage('chat'));
    act(() => result.current.completeStreamingAssistantMessage([original, correction], 'chat', { messageId: 'correction-row' }));
    act(() => result.current.updateStreamingAssistantContentItem('chat', {
      ...correction,
      status: 'cancelled',
      pendingApproval: undefined
    }));

    const rows = result.current.messages.get('chat')!;

    expect(rows.map(row => row.id)).toEqual(['original-row', 'correction-user', 'correction-row']);
    expect(rows[0].content).toEqual([original]);
    expect(rows[2].content).toMatchObject([{ toolInvocationId: 'correction', status: 'cancelled' }]);
    expect(rows[2].content[0]).not.toHaveProperty('pendingApproval');
  });

  it.each(['', ' '])('uses the content alias only when a canonical invocation ID is missing: %s', toolInvocationId => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const sparse = {
      type: 'tool_invocation' as const,
      toolInvocationId,
      contentItemId: 'shared',
      toolId: 'email',
      functionName: 'send_email',
      status: 'requires_approval' as const
    };

    act(() => result.current.setMessages(new Map([['chat', [{
      id: 'original-row',
      role: 'assistant',
      content: [sparse]
    }]]])));
    act(() => result.current.updateStreamingAssistantContentItem('chat', {
      ...sparse,
      toolInvocationId: 'canonical',
      status: 'cancelled'
    }));

    const rows = result.current.messages.get('chat')!;

    expect(rows).toHaveLength(1);
    expect(rows[0].content).toMatchObject([{ toolInvocationId: 'canonical', status: 'cancelled' }]);
  });

  it('settles cancellation on its original row and rejects stale streaming approval replay', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const tool = {
      type: 'tool_invocation' as const,
      toolInvocationId: 'cancelled-tool',
      contentItemId: 'cancelled-content',
      toolId: 'email',
      functionName: 'send_email',
      status: 'requires_approval' as const,
      pendingApproval: realtimePendingApproval
    };

    act(() => result.current.setMessages(new Map([['chat', [{
      id: 'original',
      renderKey: 'stable',
      role: 'assistant',
      content: [tool]
    }]]])));
    act(() => result.current.updateStreamingAssistantContentItem('chat', {
      ...tool,
      status: 'cancelled',
      pendingApproval: undefined
    }));
    act(() => result.current.updateStreamingAssistantContentItem('chat', tool));

    const rows = result.current.messages.get('chat')!;

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'original',
      renderKey: 'stable',
      content: [{ status: 'cancelled' }]
    });
    expect(rows[0].content[0]).not.toHaveProperty('pendingApproval');
  });

  it('keeps canonical Live captions revisable without leaving a pending assistant response', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const options = { sessionId: 'call', entryId: 'entry', messageId: 'spoken', contentItemId: 'text',
      voice: { sessionId: 'call', kind: 'spoken' as const } };

    act(() => result.current.registerRealtimeMessageItem('chat', 'assistant', options));
    act(() => result.current.updateStreamingAssistantContentItem('chat', { type: 'text', text: 'Okay.', contentItemId: 'text' }, options));

    expect(result.current.messages.get('chat')).toMatchObject([{ isStreaming: false, voice: options.voice }]);
    act(() => result.current.addUserMessage('Continue', 'chat', undefined, { messageId: 'next' }));
    act(() => result.current.updateStreamingAssistantContentItem('chat', { type: 'text', text: 'Okay, cancel that.', contentItemId: 'text' }, options));
    const rows = result.current.messages.get('chat')!;

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ isStreaming: false, content: [{ text: 'Okay, cancel that.' }] });
    expect(rows[1].id).toBe('next');
  });

  it('keeps the media ID and expiry so an uploaded recording can refresh before history arrives', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const urlExpiresAt = '2030-01-01T00:00:00Z';

    act(() => result.current.addUserMessage('', 'chat', [
      { type: 'audio/wav', data: '/audio.wav', mediaId: 'recording', urlExpiresAt },
      { type: 'video/mp4', data: '/video.mp4', mediaId: 'clip', urlExpiresAt },
    ]));

    expect(result.current.messages.get('chat')![0].content).toEqual([
      { type: 'audio', url: '/audio.wav', mediaId: 'recording', urlExpiresAt },
      { type: 'video', url: '/video.mp4', mediaId: 'clip', urlExpiresAt },
    ]);
  });

  it('preserves audio and video on the optimistic user message with the same order as the Run', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const audio = 'data:audio/mp4;base64,dGVzdA==';
    const video = 'data:video/mp4;base64,dGVzdA==';

    act(() => result.current.addUserMessage('Compare', 'chat', [
      { type: 'audio/mp4', data: audio },
      { type: 'video/mp4', data: video },
    ]));
    expect(result.current.messages.get('chat')![0].content).toEqual([
      { type: 'text', text: 'Compare' },
      { type: 'audio', url: audio },
      { type: 'video', url: video },
    ]);
  });

  it('hydrates acknowledged voice images on the existing user row without duplicating or erasing media', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });

    act(() => result.current.addUserMessage('Read this', 'voice', undefined, { messageId: 'input' }));
    act(() => result.current.addUserMessage('Next input', 'voice', undefined, { messageId: 'next' }));
    act(() => result.current.addUserMessage('Read this', 'voice', [{ type: 'image/png', data: '/signed-image', mediaId: 'image' }], { messageId: 'input' }));
    act(() => result.current.addUserMessage('Read this', 'voice', undefined, { messageId: 'input' }));
    const messages = result.current.messages.get('voice')!;

    expect(messages.map(message => message.id)).toEqual(['input', 'next']);
    expect(messages[0].content[1]).toMatchObject({ mediaId: 'image', url: '/signed-image' });
  });

  it('recovers a voice task without adopting the last spoken caption or duplicating its canonical row', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const spoken = { id: 'spoken', role: 'assistant' as const, content: [{ type: 'text' as const, text: "Checking that." }],
      voice: { sessionId: 'call', kind: 'spoken' as const } };

    act(() => result.current.setMessages(new Map([['voice', [spoken]]])));
    const metadata = { messageId: 'result', voice: { sessionId: 'call', taskId: 'task', kind: 'task_result' as const } };

    act(() => result.current.addStreamingAssistantMessage('voice', metadata));
    act(() => result.current.updateStreamingAssistantContentItem('voice', { type: 'tool_invocation', toolInvocationId: 'tool',
      toolId: 'calculator', functionName: 'calculator', status: 'approved' }));
    act(() => result.current.addStreamingAssistantMessage('voice', metadata));
    const rows = result.current.messages.get('voice')!;

    expect(rows).toHaveLength(2); expect(rows[0]).toEqual(spoken);
    expect(rows[1]).toMatchObject({ id: 'result', voice: metadata.voice, isStreaming: true });
    expect(rows[1].content).toContainEqual(expect.objectContaining({ toolInvocationId: 'tool', status: 'approved' }));
  });

  it('reconciles approval status across messages in place without disturbing ordering or another conversation', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });
    const tool = { type: 'tool_invocation' as const, toolInvocationId: 'tool-1', contentItemId: 'content-1',
      status: 'requires_approval' as const, toolId: 'email', functionName: 'send_email',
      displayArguments: { value: { subject: 'Hello' }, redactions: [], collapsed: [] } };

    act(() => result.current.setMessages(new Map([
      ['conversation-1', [{ id: 'original', renderKey: 'stable-row', role: 'assistant', content: [{ ...tool, pendingApproval: realtimePendingApproval }] },
        { id: 'later-user', role: 'user', content: [{ type: 'text', text: 'Continue' }] }]],
      ['conversation-2', [{ id: 'unrelated', role: 'assistant', content: [tool] }]],
    ])));
    const unrelated = result.current.messages.get('conversation-2');

    for (const status of ['approved', 'executing', 'approved', 'requires_approval', 'completed', 'failed'] as const) {
      act(() => result.current.updateStreamingAssistantContentItem('conversation-1', {
        type: 'tool_invocation', toolInvocationId: 'tool-1', contentItemId: 'content-1', toolId: 'email', functionName: 'send_email', status,
      }));
    }

    act(() => {
      result.current.addStreamingAssistantMessage('conversation-1');
      result.current.completeStreamingAssistantMessage([
        { type: 'tool_invocation', toolInvocationId: 'tool-1', contentItemId: 'content-1', toolId: 'email', functionName: 'send_email', status: 'completed',
          displayResult: { value: { sent: true }, redactions: [], collapsed: [] } },
        { type: 'text', text: 'Sent' },
      ], 'conversation-1', { messageId: 'final' });
    });
    const rows = result.current.messages.get('conversation-1')!;

    expect(rows.map(row => row.id)).toEqual(['original', 'later-user', 'final']);
    expect(rows[0]).toMatchObject({ renderKey: 'stable-row', content: [{ ...tool, status: 'completed',
      displayResult: { value: { sent: true } } }] });
    expect(rows[0].content[0]).not.toHaveProperty('pendingApproval');
    expect(rows[2].content).toEqual([{ type: 'text', text: 'Sent' }]);
    expect(result.current.messages.get('conversation-2')).toBe(unrelated);
  });

  it.each(['2099-01-01T00:00:00Z', undefined])('keeps row keys and saved-image identity through acknowledgment with expiry %s', (urlExpiresAt) => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });

    act(() => {
      result.current.addUserMessage('Edit it', 'editing', [{ type: 'url', data: '/saved.png', mediaId: 'image', urlExpiresAt }], { renderKey: 'user-local' });
      result.current.addStreamingAssistantMessage('editing', { renderKey: 'assistant-local' });
    });
    act(() => {
      result.current.reconcileUserMessageIdentity('Edit it', 'editing', 'user-database');
      result.current.completeStreamingAssistantMessage([{ type: 'text', text: 'Done.' }], 'editing', { messageId: 'assistant-database', sequence: 2 });
    });
    const messages = result.current.messages.get('editing')!;

    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ id: 'user-database', renderKey: 'user-local' });
    expect(messages[0].content[1]).toMatchObject({ mediaId: 'image', url: '/saved.png' });
    expect(messages[1]).toMatchObject({ id: 'assistant-database', renderKey: 'assistant-local', isStreaming: false });
  });
});

const realtimePendingApproval: PendingRunApproval = {
  approvalRequestId: 'approval-open-1',
  checkpointId: 'checkpoint-open-1',
  summary: 'Approve demo calculator execution',
  status: 'pending',
  createdAt: '2026-05-19T00:00:00.000Z',
  gatedToolCalls: [
    {
      providerCallId: 'call-open-1',
      toolName: 'approval_required_calculator',
      toolArgumentsHash: 'hash-open-1',
      summary: 'Approve demo calculator execution',
      approvalCategory: 'demo_calculator',
      requestedPayloadPreview: { left: 12, right: 5, operation: 'subtract' },
    },
  ],
};

const TestProbe = () => {
  const context = React.useContext(MessagesContext);

  if (!context) {
    throw new Error('MessagesContext not available');
  }

  const messages = context.messages.get('conversation-1') ?? [];

  return (
    <>
      <button type="button" onClick={() => context.addStreamingAssistantMessage('conversation-1')}>add-empty</button>
      <button type="button" onClick={() => context.addUserMessage('again', 'conversation-1')}>add-user</button>
      <button type="button" onClick={() => context.reconcileUserMessageIdentity('again', 'conversation-1', 'persisted-user-1')}>reconcile-user</button>
      <button type="button" onClick={() => {
        context.addUserMessage('run request', 'conversation-1', undefined, { messageId: 'run-user-1' });
        context.addStreamingAssistantMessage('conversation-1');
        context.associateRunWithMessages('conversation-1', 'run-1', 'run-user-1');
      }}>start-associated-run</button>
      <button type="button" onClick={() => {
        context.completeStreamingAssistantMessage(
          [{ type: 'text', text: 'Partial answer' }],
          'conversation-1',
          { messageId: 'run-assistant-1' },
        );
        context.markRunAssistantMessageIncomplete('conversation-1', 'run-1', 'run-assistant-1');
      }}>fail-associated-run</button>
      <button type="button" onClick={() => context.addUserMessage('again', 'conversation-1', undefined, { messageId: 'persisted-user-1', sequence: 1 })}>add-persisted-user</button>
      <button type="button" onClick={() => context.addUserMessage('old persisted user', 'conversation-1', undefined, { messageId: 'old-user', sequence: 10 })}>add-old-persisted-user</button>
      <button type="button" onClick={() => context.addUserMessage('what is the weather?', 'conversation-1', undefined, { sessionId: 'rt-session-1', timelineItemId: 'item-user-1', contentItemId: 'content-user-1', turnId: 'interaction-1', receivedSequence: 1 })}>add-metadata-user</button>
      <button type="button" onClick={() => context.addUserMessage('what is the weather tomorrow?', 'conversation-1', undefined, { sessionId: 'rt-session-1', timelineItemId: 'item-user-1', contentItemId: 'content-user-1', turnId: 'interaction-1', receivedSequence: 2 })}>update-metadata-user</button>
      <button type="button" onClick={() => context.addUserMessage('thank you', 'conversation-1', undefined, { sessionId: 'rt-session-1', timelineItemId: 'item-user-late', previousItemId: null, contentItemId: 'content-user-late', turnId: 'interaction-late', receivedSequence: 5 })}>add-late-previous-user</button>
      <button type="button" onClick={() => context.addUserMessage('reconnected user turn', 'conversation-1', undefined, { sessionId: 'rt-session-2', timelineItemId: 'item-user-reconnect', previousItemId: 'item-hidden-history', contentItemId: 'content-user-reconnect', turnId: 'interaction-reconnect', receivedSequence: 18 })}>add-hidden-anchor-user</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Visible reconnect assistant.', { sessionId: 'rt-session-2', timelineItemId: 'item-assistant-reconnect', previousItemId: 'item-user-reconnect', contentItemId: 'content-assistant-reconnect', turnId: 'interaction-reconnect', receivedSequence: 19 })}>add-hidden-anchor-assistant</button>
      <button type="button" onClick={() => context.addUserMessage('old realtime user', 'conversation-1', undefined, { sessionId: 'rt-session-old', timelineItemId: 'item-old-user', previousItemId: null, contentItemId: 'content-old-user', turnId: 'interaction-old', receivedSequence: 50 })}>add-old-realtime-user</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Old realtime assistant.', { sessionId: 'rt-session-old', timelineItemId: 'item-old-assistant', previousItemId: 'item-old-user', contentItemId: 'content-old-assistant', turnId: 'interaction-old', receivedSequence: 60 })}>add-old-realtime-assistant</button>
      <button type="button" onClick={() => context.addUserMessage('new reconnect user', 'conversation-1', undefined, { sessionId: 'rt-session-new', timelineItemId: 'item-new-user', previousItemId: null, contentItemId: 'content-new-user', turnId: 'interaction-new', receivedSequence: 11 })}>add-new-reconnect-user</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'New reconnect assistant.', { sessionId: 'rt-session-new', timelineItemId: 'item-new-assistant', previousItemId: 'item-new-user', contentItemId: 'content-new-assistant', turnId: 'interaction-new', receivedSequence: 27 })}>add-new-reconnect-assistant</button>
      <button type="button" onClick={() => context.registerRealtimeMessageItem('conversation-1', 'user', { sessionId: 'rt-session-1', timelineItemId: 'item-user-placeholder', previousItemId: null, contentItemId: 'content-user-placeholder', turnId: 'interaction-placeholder', receivedSequence: 0 })}>register-user-placeholder</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Waiting on transcript order.', { sessionId: 'rt-session-1', timelineItemId: 'item-assistant-after-placeholder', previousItemId: 'item-user-placeholder', contentItemId: 'content-assistant-placeholder', turnId: 'interaction-placeholder', receivedSequence: 1 })}>add-placeholder-child-assistant</button>
      <button type="button" onClick={() => context.addUserMessage('placeholder became text', 'conversation-1', undefined, { sessionId: 'rt-session-1', timelineItemId: 'item-user-placeholder', previousItemId: null, contentItemId: 'content-user-placeholder', turnId: 'interaction-placeholder', receivedSequence: 2 })}>finalize-user-placeholder</button>
      <button type="button" onClick={() => context.removeRealtimeMessageItem('conversation-1', { sessionId: 'rt-session-1', timelineItemId: 'item-user-placeholder', contentItemId: 'content-user-placeholder', turnId: 'interaction-placeholder', receivedSequence: 2 })}>remove-user-placeholder</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Partial')}>add-text</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Final answer', { contentItemId: 'gaia_text_1' })}>add-keyed-final-text</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'It is sunny.', { sessionId: 'rt-session-1', timelineItemId: 'item-assistant-1', contentItemId: 'content-assistant-1', turnId: 'interaction-1', receivedSequence: 2 })}>add-metadata-assistant</button>
      <button type="button" onClick={() => context.addUserMessage('can you tell me a joke?', 'conversation-1', undefined, { sessionId: 'rt-session-1', timelineItemId: 'item-user-2', previousItemId: 'item-user-1', contentItemId: 'content-user-2', turnId: 'interaction-2', receivedSequence: 3 })}>add-second-user-after-first-anchor</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Hi! I am GAIA.', { sessionId: 'rt-session-1', timelineItemId: 'item-assistant-after-late-user', previousItemId: 'item-user-late', contentItemId: 'content-assistant-late', turnId: 'interaction-late', receivedSequence: 2 })}>add-previous-linked-assistant</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Let me spin another little tale for you.', { sessionId: 'rt-session-1', timelineItemId: 'item-commentary-1', contentItemId: 'content-commentary-1', turnId: 'interaction-1', receivedSequence: 2, contentType: 'intermediate_text' })}>add-realtime-intermediate</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'GAIA here. Once upon a time...', { sessionId: 'rt-session-1', timelineItemId: 'item-final-1', contentItemId: 'content-final-1', turnId: 'interaction-1', receivedSequence: 3 })}>add-realtime-final-stream</button>
      <button type="button" onClick={() => context.addUserMessage('I approve.', 'conversation-1', undefined, { sessionId: 'rt-session-1', timelineItemId: 'item-approval-user', contentItemId: 'content-approval-user', turnId: 'interaction-approval', receivedSequence: 10 })}>add-approval-user</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'tool-approval', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'completed' }, { sessionId: 'rt-session-1', timelineItemId: 'item-approval-tool', contentItemId: 'content-approval-tool', turnId: 'interaction-approval', receivedSequence: 1 })}>add-approval-tool-with-low-sequence</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'tool-order', contentItemId: 'content-order-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'completed' }, { sessionId: 'rt-session-1', timelineItemId: 'item-order-tool', contentItemId: 'content-order-tool', turnId: 'interaction-order', receivedSequence: 2 })}>add-order-tool-first</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Okay, I’ll run a quick calculation with some sample values now.', { sessionId: 'rt-session-1', timelineItemId: 'item-order-assistant', contentItemId: 'content-order-intermediate', turnId: 'interaction-order', receivedSequence: 3, contentType: 'intermediate_text' })}>add-order-intermediate-after-tool</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Got it, I’ll run that now with some simple numbers.', { sessionId: 'rt-session-1', timelineItemId: 'item-order-second-assistant', contentItemId: 'content-order-second-intermediate', turnId: 'interaction-order', receivedSequence: 4, contentType: 'intermediate_text' })}>add-order-second-intermediate</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'tool-order-live-approval', contentItemId: 'content-order-live-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'requires_approval', pendingApproval: realtimePendingApproval }, { sessionId: 'rt-session-1', timelineItemId: 'item-order-live-tool', contentItemId: 'content-order-live-tool', turnId: 'interaction-order', receivedSequence: 5 })}>add-order-live-approval-tool</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Please approve or deny it.', { sessionId: 'rt-session-1', timelineItemId: 'item-order-live-prompt', contentItemId: 'content-order-live-prompt', turnId: 'interaction-order', receivedSequence: 6 })}>add-order-live-approval-prompt</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'The result is 20.', { sessionId: 'rt-session-1', timelineItemId: 'item-order-assistant', contentItemId: 'content-order-final', turnId: 'interaction-order', receivedSequence: 4 })}>add-order-final-text</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Sure, I’ll check the weather again for Monroe, Michigan.', { sessionId: 'rt-session-1', timelineItemId: 'item-duplicate-prefix-assistant', contentItemId: 'content-duplicate-prefix-intermediate', turnId: 'interaction-duplicate-prefix', receivedSequence: 1, contentType: 'intermediate_text' })}>add-duplicate-prefix-intermediate</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'tool-duplicate-prefix', contentItemId: 'content-duplicate-prefix-tool', toolId: 'weather', functionName: 'get_current_weather', status: 'completed' }, { sessionId: 'rt-session-1', timelineItemId: 'item-duplicate-prefix-tool', contentItemId: 'content-duplicate-prefix-tool', turnId: 'interaction-duplicate-prefix', receivedSequence: 2 })}>add-duplicate-prefix-tool</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Sure, I’ll check the weather again for Monroe, Michigan. It’s still around 88 degrees Fahrenheit with cloudy skies.', { sessionId: 'rt-session-1', timelineItemId: 'item-duplicate-prefix-assistant', contentItemId: 'content-duplicate-prefix-final', turnId: 'interaction-duplicate-prefix', receivedSequence: 3 })}>add-duplicate-prefix-final</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'intermediate_text', contentItemId: 'content-order-intermediate', text: 'Okay, I’ll run a quick calculation with some sample values now.' },
        { type: 'tool_invocation', toolInvocationId: 'tool-order-same-message', contentItemId: 'content-order-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'requires_approval' },
        { type: 'text', contentItemId: 'content-order-prompt', text: 'Please approve this action.' },
      ], 'conversation-1', { messageId: 'assistant-order-message', sessionId: 'rt-session-1', timelineItemId: 'item-order-assistant', contentItemId: 'content-order-prompt', turnId: 'interaction-order', receivedSequence: 2 })}>add-order-approval-message</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'intermediate_text', contentItemId: 'content-order-intermediate', text: 'Okay, I’ll run a quick calculation with some sample values now.' },
        { type: 'tool_invocation', toolInvocationId: 'tool-order-same-message', contentItemId: 'content-order-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'completed' },
        { type: 'text', contentItemId: 'content-order-final', text: 'The result is 20.' },
      ], 'conversation-1', { messageId: 'assistant-order-message', sessionId: 'rt-session-1', timelineItemId: 'item-order-assistant', contentItemId: 'content-order-final', turnId: 'interaction-order', receivedSequence: 4 })}>complete-order-approval-message</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'intermediate_text', contentItemId: 'content-approval-progress', text: 'Preparing the approval request.' },
        { type: 'tool_invocation', toolInvocationId: 'tool-shared', contentItemId: 'content-shared-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'requires_approval' },
        { type: 'text', contentItemId: 'content-approval-prompt', text: 'Please approve the request in your UI.' },
      ], 'conversation-1', { messageId: 'assistant-approval-required', sessionId: 'rt-session-1', timelineItemId: 'item-approval-required', contentItemId: 'content-approval-prompt', turnId: 'interaction-approval-required', receivedSequence: 11 })}>add-realtime-approval-required</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'tool-shared', contentItemId: 'content-shared-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'completed' }, { sessionId: 'rt-session-1', timelineItemId: 'item-approval-completed', contentItemId: 'content-shared-tool', turnId: 'interaction-approval-completed', receivedSequence: 12 })}>add-realtime-approval-completed</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'tool-shared', contentItemId: 'content-shared-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'executing' }, { sessionId: 'rt-session-1', timelineItemId: 'item-approval-completed', contentItemId: 'content-shared-tool', turnId: 'interaction-approval-completed', receivedSequence: 13 })}>add-realtime-approval-late-executing</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'tool_invocation', toolInvocationId: 'tool-shared', contentItemId: 'content-shared-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'completed' },
        { type: 'text', contentItemId: 'content-approval-final', text: 'The approved result is ready.' },
      ], 'conversation-1', { messageId: 'assistant-approval-final', sessionId: 'rt-session-1', timelineItemId: 'item-approval-final', contentItemId: 'content-approval-final', turnId: 'interaction-approval-required', receivedSequence: 13 })}>complete-realtime-approval-final</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'tool_invocation', toolInvocationId: 'tool-open-approval', contentItemId: 'content-open-approval-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'requires_approval' },
      ], 'conversation-1', { messageId: 'assistant-open-approval', sessionId: 'rt-session-1', timelineItemId: 'item-open-approval-tool', contentItemId: 'content-open-approval-tool', turnId: 'interaction-open-approval', receivedSequence: 20 })}>complete-open-approval-tool-only</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'tool_invocation', toolInvocationId: 'tool-open-approval', contentItemId: 'content-open-approval-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'completed', pendingApproval: realtimePendingApproval },
      ], 'conversation-1', { messageId: 'assistant-open-approval', sessionId: 'rt-session-1', timelineItemId: 'item-open-approval-tool', contentItemId: 'content-open-approval-tool', turnId: 'interaction-open-approval', receivedSequence: 20 })}>complete-open-completed-pending-approval-tool</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Please approve or deny this action.', { sessionId: 'rt-session-1', timelineItemId: 'item-open-approval-prompt', contentItemId: 'content-open-approval-prompt', turnId: 'interaction-open-approval', receivedSequence: 21 })}>stream-open-approval-prompt</button>
      <button type="button" onClick={() => context.addUserMessage('Run the approval calculator.', 'conversation-1', undefined, { messageId: 'xai-approval-user', sequence: 3, sessionId: 'rt-session-xai', timelineItemId: 'item-xai-approval-user', contentItemId: 'content-xai-approval-user', turnId: 'interaction-xai-approval', receivedSequence: 10 })}>add-xai-sequence-approval-user</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'text', contentItemId: 'content-xai-approval-prompt', text: 'Please approve this action.' },
        { type: 'tool_invocation', toolInvocationId: 'tool-xai-approval', contentItemId: 'content-xai-approval-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'completed' },
      ], 'conversation-1', { messageId: 'xai-approval-prompt', sequence: 4, sessionId: 'rt-session-xai', timelineItemId: 'item-xai-approval-prompt', previousItemId: 'item-xai-approval-user', contentItemId: 'content-xai-approval-prompt', turnId: 'interaction-xai-approval', receivedSequence: 26 })}>complete-xai-sequence-approval-prompt</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'The calculation has been approved and completed.', { sessionId: 'rt-session-xai', timelineItemId: 'item-xai-final-result', previousItemId: 'item-xai-hidden-tool-output', contentItemId: 'content-xai-final-result', turnId: 'interaction-xai-approval', receivedSequence: 38 })}>stream-xai-final-result</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'text', contentItemId: 'content-xai-final-result', text: 'The calculation has been approved and completed.' },
      ], 'conversation-1', { messageId: 'xai-final-result', sequence: 5, sessionId: 'rt-session-xai', timelineItemId: 'item-xai-final-result', previousItemId: 'item-xai-hidden-tool-output', contentItemId: 'content-xai-final-result', turnId: 'interaction-xai-approval', receivedSequence: 38 })}>complete-xai-sequence-final-result</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Got it, I will call the calculator.', { sessionId: 'rt-session-xai-live', timelineItemId: 'item-xai-live-prelude', contentItemId: 'content-xai-live-prelude', turnId: 'interaction-xai-live-approval', receivedSequence: 20 })}>stream-xai-live-approval-prelude</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'tool-xai-live-approval', contentItemId: 'content-xai-live-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'requires_approval' }, { sessionId: 'rt-session-xai-live', timelineItemId: 'item-xai-live-tool', contentItemId: 'content-xai-live-tool', turnId: 'interaction-xai-live-approval', receivedSequence: 21 })}>add-xai-live-approval-tool</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Please approve or deny this action.', { sessionId: 'rt-session-xai-live', timelineItemId: 'item-xai-live-prompt', contentItemId: 'content-xai-live-prompt', turnId: 'interaction-xai-live-approval', receivedSequence: 22 })}>stream-xai-live-approval-prompt</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'tool-xai-live-approval', contentItemId: 'content-xai-live-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'completed' }, { sessionId: 'rt-session-xai-live', timelineItemId: 'item-xai-live-tool-completed', contentItemId: 'content-xai-live-tool', turnId: 'interaction-xai-live-approval', receivedSequence: 23 })}>complete-xai-live-approval-tool</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', {
        type: 'tool_invocation',
        toolInvocationId: 'tool-xai-live-approval',
        contentItemId: 'content-xai-live-tool',
        toolId: 'approval_demo',
        functionName: 'approval_required_calculator',
        status: 'cancelled'
      }, {
        sessionId: 'rt-session-xai-live',
        timelineItemId: 'item-xai-live-tool-completed',
        contentItemId: 'content-xai-live-tool',
        turnId: 'interaction-xai-live-approval',
        receivedSequence: 23
      })}>cancel-xai-live-approval-tool</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'The calculator result is ready.', { sessionId: 'rt-session-xai-live', timelineItemId: 'item-xai-live-final', previousItemId: 'item-xai-live-hidden-tool-output', contentItemId: 'content-xai-live-final', turnId: 'interaction-xai-live-approval', receivedSequence: 24 })}>stream-xai-live-post-approval-final</button>
      <button type="button" onClick={() => context.addUserMessage('Thank you so much, you are kind.', 'conversation-1', undefined, { sessionId: 'rt-session-xai', timelineItemId: 'item-xai-next-user', previousItemId: 'item-xai-approval-user', contentItemId: 'content-xai-next-user', turnId: 'interaction-xai-next', receivedSequence: 40 })}>add-xai-live-next-user</button>
      <button type="button" onClick={() => context.addUserMessage('Thank you so much, you are kind.', 'conversation-1', undefined, { messageId: 'xai-next-user', sequence: 6, sessionId: 'rt-session-xai', timelineItemId: 'item-xai-next-user', previousItemId: 'item-xai-approval-user', contentItemId: 'content-xai-next-user', turnId: 'interaction-xai-next', receivedSequence: 40 })}>persist-xai-live-next-user</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'text', contentItemId: 'content-xai-next-assistant', text: 'You are very welcome.' },
      ], 'conversation-1', { messageId: 'xai-next-assistant', sequence: 7, sessionId: 'rt-session-xai', timelineItemId: 'item-xai-next-assistant', previousItemId: 'item-xai-next-user', contentItemId: 'content-xai-next-assistant', turnId: 'interaction-xai-next', receivedSequence: 47 })}>complete-xai-live-next-assistant</button>
      <button type="button" onClick={() => context.addUserMessage('live user awaiting persistence', 'conversation-1', undefined, { sessionId: 'rt-session-order', timelineItemId: 'item-order-live-user', contentItemId: 'content-order-live-user', turnId: 'interaction-order-live', receivedSequence: 1 })}>add-live-user-before-sequenced-assistant</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'text', contentItemId: 'content-order-live-assistant', text: 'Assistant answer after live user.' },
      ], 'conversation-1', { messageId: 'order-live-assistant', sequence: 20, sessionId: 'rt-session-order', timelineItemId: 'item-order-live-assistant', previousItemId: 'item-order-live-user', contentItemId: 'content-order-live-assistant', turnId: 'interaction-order-live', receivedSequence: 2 })}>complete-sequenced-assistant-after-live-user</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'intermediate_text', contentItemId: 'content-duplicate-progress', text: 'Preparing the approval request.' },
        { type: 'tool_invocation', toolInvocationId: 'tool-duplicate', contentItemId: 'content-duplicate-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'requires_approval' },
        { type: 'tool_invocation', toolInvocationId: 'tool-duplicate', contentItemId: 'content-duplicate-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'completed' },
        { type: 'text', contentItemId: 'content-duplicate-final', text: 'The approved result is ready.' },
      ], 'conversation-1', { messageId: 'assistant-duplicate-approval', sessionId: 'rt-session-1', timelineItemId: 'item-duplicate-approval', contentItemId: 'content-duplicate-final', turnId: 'interaction-duplicate-approval', receivedSequence: 14 })}>complete-duplicate-approval-message</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'intermediate_text', contentItemId: 'content-commentary-1', text: 'Let me spin another little tale for you.' },
        { type: 'text', contentItemId: 'content-final-1', text: 'GAIA here. Once upon a time...' },
      ], 'conversation-1', { messageId: 'assistant-final-1', sessionId: 'rt-session-1', timelineItemId: 'item-final-1', contentItemId: 'content-final-1', turnId: 'interaction-1', receivedSequence: 4 })}>complete-realtime-final-with-intermediate</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'tool-1', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'requires_approval' })}>add-tool-only</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Scanning files', { contentType: 'intermediate_text' })}>add-intermediate-text</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'First chunk', { contentType: 'intermediate_text', contentItemId: 'msg-1' })}>add-first-chunk</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Second chunk', { contentType: 'intermediate_text', contentItemId: 'msg-2' })}>add-second-chunk</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Preparing the tool call.', { contentItemId: 'gaia_text_1' })}>add-pre-tool-text</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Preparing the tool call.', { contentType: 'intermediate_text', contentItemId: 'gaia_text_1' })}>reclassify-pre-tool-text</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'First chunk\n\nSecond chunk', { contentType: 'intermediate_text', skipIfIntermediateTextAlreadyRepresented: true })}>complete-combined-chunks</button>
      <button type="button" onClick={() => context.updateStreamingAssistantReasoning('conversation-1', 'Thinking through approval state')}>add-reasoning</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'reasoning_text', text: 'First reasoning block' })}>add-first-reasoning-item</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'reasoning_text', contentItemId: 'reasoning-1', text: 'First reasoning block' })}>add-keyed-first-reasoning-item</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Older weather reasoning' },
        { type: 'text', contentItemId: 'gaia_text_1', text: 'Older final answer' },
      ], 'conversation-1', { messageId: 'older-weather-message' })}>add-old-weather-reasoning-message</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Planning weather calls' }, { receivedSequence: 0 })}>add-weather-reasoning-delta</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Planning weather calls done' }, { receivedSequence: 88 })}>settle-weather-reasoning</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'weather-tool-1', contentItemId: 'weather-tool-content-1', toolId: 'weather', functionName: 'get_current_weather', status: 'started' }, { receivedSequence: 90 })}>start-weather-tool-1</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'weather-tool-2', contentItemId: 'weather-tool-content-2', toolId: 'weather', functionName: 'get_current_weather', status: 'started' }, { receivedSequence: 92 })}>start-weather-tool-2</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'weather-tool-3', contentItemId: 'weather-tool-content-3', toolId: 'weather', functionName: 'get_current_weather', status: 'started' }, { receivedSequence: 94 })}>start-weather-tool-3</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'weather-tool-1', contentItemId: 'weather-tool-content-1', toolId: 'weather', functionName: 'get_current_weather', status: 'completed' }, { receivedSequence: 95 })}>complete-weather-tool-1</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'weather-tool-2', contentItemId: 'weather-tool-content-2', toolId: 'weather', functionName: 'get_current_weather', status: 'completed' }, { receivedSequence: 96 })}>complete-weather-tool-2</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'weather-tool-3', contentItemId: 'weather-tool-content-3', toolId: 'weather', functionName: 'get_current_weather', status: 'completed' }, { receivedSequence: 97 })}>complete-weather-tool-3</button>
      <button type="button" onClick={() => context.updateStreamingAssistantMessage('conversation-1', 'Called it 3 random times.', { contentItemId: 'gaia_text_1', receivedSequence: 98 })}>add-weather-final-text</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Planning weather calls done' },
        { type: 'tool_invocation', toolInvocationId: 'weather-tool-1', contentItemId: 'weather-tool-content-1', toolId: 'weather', functionName: 'get_current_weather', status: 'completed' },
        { type: 'tool_invocation', toolInvocationId: 'weather-tool-2', contentItemId: 'weather-tool-content-2', toolId: 'weather', functionName: 'get_current_weather', status: 'completed' },
        { type: 'tool_invocation', toolInvocationId: 'weather-tool-3', contentItemId: 'weather-tool-content-3', toolId: 'weather', functionName: 'get_current_weather', status: 'completed' },
        { type: 'text', contentItemId: 'gaia_text_1', text: 'Called it 3 random times.' },
      ], 'conversation-1', { messageId: 'assistant-weather' })}>complete-weather-canonical</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'reasoning_text', text: 'Second reasoning block' })}>add-second-reasoning-item</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'run-tool-1', contentItemId: 'run-tool-content-1', toolId: 'localAgent', functionName: 'local_agent_get_display_info', status: 'completed' })}>add-run-first-tool</button>
      <button type="button" onClick={() => context.updateStreamingAssistantContentItem('conversation-1', { type: 'tool_invocation', toolInvocationId: 'run-tool-2', contentItemId: 'run-tool-content-2', toolId: 'localAgent', functionName: 'local_agent_take_screenshot', status: 'completed' })}>add-run-second-tool</button>
      <button type="button" onClick={() => context.updateStreamingAssistantReasoning('conversation-1', 'First reasoning block')}>add-duplicate-transient-reasoning</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([{ type: 'text', text: 'Final answer' }], 'conversation-1')}>complete-text-only</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([{ type: 'text', contentItemId: 'gaia_text_1', text: 'Final answer' }], 'conversation-1', { messageId: 'assistant-1' })}>complete-keyed-text-with-id</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([{ type: 'text', contentItemId: 'gaia_text_1', text: 'Canonical answer' }], 'conversation-1', { messageId: 'assistant-result-1', sequence: 42 })}>complete-canonical-text-with-id</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'reasoning_text', text: 'First reasoning block' },
        { type: 'reasoning_text', text: 'Second reasoning block' },
        { type: 'text', text: 'Final answer' },
      ], 'conversation-1')}>complete-with-reasoning-items</button>
      <button type="button" onClick={() => context.completeStreamingAssistantMessage([
        { type: 'tool_invocation', toolInvocationId: 'run-tool-1', contentItemId: 'run-tool-content-1', toolId: 'localAgent', functionName: 'local_agent_get_display_info', status: 'completed' },
        { type: 'reasoning_text', contentItemId: 'reasoning-1', text: 'First reasoning block' },
        { type: 'tool_invocation', toolInvocationId: 'run-tool-2', contentItemId: 'run-tool-content-2', toolId: 'localAgent', functionName: 'local_agent_take_screenshot', status: 'completed' },
        { type: 'text', contentItemId: 'gaia_text_1', text: 'Final answer' },
      ], 'conversation-1', { messageId: 'assistant-run-tools-reasoning' })}>complete-run-tools-reasoning</button>
      <button type="button" onClick={() => context.removeStreamingFlagFromAssistantMessage('conversation-1')}>settle</button>
      <div data-testid="message-count">{messages.length}</div>
      <div data-testid="latest-message">{JSON.stringify(messages.at(-1) ?? null)}</div>
      <div data-testid="messages">{JSON.stringify(messages)}</div>
    </>
  );

};

describe('MessagesProvider', () => {
  it('appends entry-only voice placeholders after saved history and keeps deltas in that position', () => {
    const { result } = renderHook(() => React.useContext(MessagesContext)!, { wrapper: MessagesProvider });

    act(() => result.current.setMessages(new Map([['conversation-1', [
      { id: 'saved-user', role: 'user', sequence: 1, content: [{ type: 'text', text: 'Saved question' }] },
      { id: 'saved-assistant', role: 'assistant', sequence: 2, content: [{ type: 'text', text: 'Saved answer' }] },
    ]]])));

    const user = { sessionId: 'new-session', entryId: 'new-user', entryIndex: 0, turnId: 'new-turn' };
    const assistant = { ...user, entryId: 'new-assistant', entryIndex: 1 };

    act(() => {
      result.current.registerRealtimeMessageItem('conversation-1', 'user', user);
      result.current.registerRealtimeMessageItem('conversation-1', 'assistant', assistant);
    });
    const rowIds = () => result.current.messages.get('conversation-1')!.map(row => row.realtime?.source?.entryId ?? row.id);

    expect(rowIds()).toEqual(['saved-user', 'saved-assistant', 'new-user', 'new-assistant']);

    act(() => {
      result.current.addUserMessage('Live question', 'conversation-1', undefined, { ...user, timelineItemId: 'user-item' });
      result.current.updateStreamingAssistantMessage('conversation-1', 'Live answer', { ...assistant, timelineItemId: 'assistant-item' });
    });

    expect(rowIds()).toEqual(['saved-user', 'saved-assistant', 'new-user', 'new-assistant']);
    expect(result.current.messages.get('conversation-1')!.map(row => row.content)).toEqual([
      [{ type: 'text', text: 'Saved question' }], [{ type: 'text', text: 'Saved answer' }],
      [{ type: 'text', text: 'Live question' }], [{ type: 'text', text: 'Live answer' }],
    ]);
  });

  it('anchors a Run to its turn and marks only that assistant output incomplete', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('start-associated-run'));
    fireEvent.click(screen.getByText('fail-associated-run'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toEqual([
      {
        id: 'run-user-1',
        role: 'user',
        content: [{ type: 'text', text: 'run request' }],
        runId: 'run-1',
      },
      {
        id: 'run-assistant-1',
        role: 'assistant',
        content: [{ type: 'text', text: 'Partial answer' }],
        runId: 'run-1',
        isStreaming: false,
        isIncomplete: true,
      },
    ]);
  });

  it('promotes an optimistic user message to its durable identity without adding another row', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-user'));
    fireEvent.click(screen.getByText('reconcile-user'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toEqual([{
      id: 'persisted-user-1',
      role: 'user',
      content: [{ type: 'text', text: 'again' }],
    }]);
  });

  it('removes the optimistic row if refreshed history already contains its durable identity', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-user'));
    fireEvent.click(screen.getByText('add-persisted-user'));
    fireEvent.click(screen.getByText('reconcile-user'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toEqual([{
      id: 'persisted-user-1',
      sequence: 1,
      role: 'user',
      content: [{ type: 'text', text: 'again' }],
    }]);
  });

  it('routes reused REST reasoning content ids to the active streaming assistant row', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-old-weather-reasoning-message'));
    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-weather-reasoning-delta'));
    fireEvent.click(screen.getByText('settle-weather-reasoning'));
    fireEvent.click(screen.getByText('start-weather-tool-1'));
    fireEvent.click(screen.getByText('start-weather-tool-2'));
    fireEvent.click(screen.getByText('start-weather-tool-3'));
    fireEvent.click(screen.getByText('complete-weather-tool-1'));
    fireEvent.click(screen.getByText('complete-weather-tool-2'));
    fireEvent.click(screen.getByText('complete-weather-tool-3'));
    fireEvent.click(screen.getByText('add-weather-final-text'));

    let messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(2);
    expect(messages[0].content).toEqual([
      { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Older weather reasoning' },
      { type: 'text', contentItemId: 'gaia_text_1', text: 'Older final answer' },
    ]);
    expect(messages[1].content.map((item: { type: string }) => item.type)).toEqual([
      'reasoning_text',
      'tool_invocation',
      'tool_invocation',
      'tool_invocation',
      'text',
    ]);
    expect(messages[1].content.map((item: { contentItemId?: string }) => item.contentItemId)).toEqual([
      'gaia_reasoning_1',
      'weather-tool-content-1',
      'weather-tool-content-2',
      'weather-tool-content-3',
      'gaia_text_1',
    ]);

    fireEvent.click(screen.getByText('complete-weather-canonical'));

    messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(2);
    expect(messages[0].content).toEqual([
      { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'Older weather reasoning' },
      { type: 'text', contentItemId: 'gaia_text_1', text: 'Older final answer' },
    ]);
    expect(messages[1].content.map((item: { type: string }) => item.type)).toEqual([
      'reasoning_text',
      'tool_invocation',
      'tool_invocation',
      'tool_invocation',
      'text',
    ]);
    expect(messages[1].content.filter((item: { type: string }) => item.type === 'reasoning_text')).toHaveLength(1);
    expect(messages[1].content.filter((item: { type: string }) => item.type === 'tool_invocation')).toHaveLength(3);
  });

  it('normalizes duplicate pending and terminal approval cards in the same completed message', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('complete-duplicate-approval-message'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');
    const toolInvocations = messages[0].content.filter((item: { type: string }) => item.type === 'tool_invocation');

    expect(toolInvocations).toHaveLength(1);
    expect(toolInvocations[0].status).toBe('completed');
    expect(JSON.stringify(messages)).not.toContain('requires_approval');
  });

  it('does not let late nonterminal approval updates overwrite terminal tool state', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-realtime-approval-required'));
    fireEvent.click(screen.getByText('add-realtime-approval-completed'));
    fireEvent.click(screen.getByText('add-realtime-approval-late-executing'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages[0].content[1].status).toBe('completed');
  });

  it('settles stale realtime approval-required cards in place when a terminal tool result arrives', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-realtime-approval-required'));
    let messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0].content.map((item: { text?: string }) => item.text).filter(Boolean)).toEqual([
      'Preparing the approval request.',
      'Please approve the request in your UI.',
    ]);
    expect(messages[0].content[1].status).toBe('requires_approval');

    fireEvent.click(screen.getByText('add-realtime-approval-completed'));
    messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0].content[1].status).toBe('completed');
    expect(messages[0].content.map((item: { text?: string }) => item.text).filter(Boolean)).toEqual([
      'Preparing the approval request.',
      'Please approve the request in your UI.',
    ]);

    fireEvent.click(screen.getByText('complete-realtime-approval-final'));
    messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(2);
    expect(messages[0].id).toBe('assistant-approval-required');
    expect(messages[0].content[1].status).toBe('completed');
    expect(messages[1].id).toBe('assistant-approval-final');
    expect(messages[1].content).toEqual([{ type: 'text', contentItemId: 'content-approval-final', text: 'The approved result is ready.' }]);
    expect(JSON.stringify(messages)).not.toContain('requires_approval');
  });

  it('does not move a sequenced assistant completion above an unsequenced live user row', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-live-user-before-sequenced-assistant'));
    fireEvent.click(screen.getByText('complete-sequenced-assistant-after-live-user'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages.map((message: { id?: string | null; role: string }) => `${message.role}:${message.id ?? 'live'}`)).toEqual([
      'user:live',
      'assistant:order-live-assistant',
    ]);
    expect(messages[1].sequence).toBe(20);
  });

  it('keeps xAI post-approval live rows anchored without merging separate messages', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-xai-sequence-approval-user'));
    fireEvent.click(screen.getByText('complete-xai-sequence-approval-prompt'));
    fireEvent.click(screen.getByText('stream-xai-final-result'));

    let messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages.map((message: { id?: string | null; role: string }) => `${message.role}:${message.id ?? 'live'}`)).toEqual([
      'user:xai-approval-user',
      'assistant:xai-approval-prompt',
      'assistant:live',
    ]);
    expect(messages[1].content.some((item: { type: string }) => item.type === 'tool_invocation')).toBe(true);
    expect(messages[1].content.map((item: { text?: string }) => item.text).filter(Boolean)).toEqual([
      'Please approve this action.',
    ]);
    expect(messages[2].content).toEqual([
      { type: 'text', contentItemId: 'content-xai-final-result', text: 'The calculation has been approved and completed.' },
    ]);

    fireEvent.click(screen.getByText('complete-xai-sequence-final-result'));
    fireEvent.click(screen.getByText('add-xai-live-next-user'));

    messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages.map((message: { id?: string }) => message.id ?? null)).toEqual([
      'xai-approval-user',
      'xai-approval-prompt',
      'xai-final-result',
      null,
    ]);

    fireEvent.click(screen.getByText('persist-xai-live-next-user'));
    fireEvent.click(screen.getByText('complete-xai-live-next-assistant'));

    messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages.map((message: { id?: string }) => message.id)).toEqual([
      'xai-approval-user',
      'xai-approval-prompt',
      'xai-final-result',
      'xai-next-user',
      'xai-next-assistant',
    ]);
    expect(messages.map((message: { sequence?: number }) => message.sequence)).toEqual([3, 4, 5, 6, 7]);
    expect(messages[1].content.some((item: { type: string }) => item.type === 'tool_invocation')).toBe(true);
    expect(messages[2].content).toEqual([
      { type: 'text', contentItemId: 'content-xai-final-result', text: 'The calculation has been approved and completed.' },
    ]);
  });

  it('preserves content order when approval completion updates the same realtime message', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-order-approval-message'));
    fireEvent.click(screen.getByText('complete-order-approval-message'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0].id).toBe('assistant-order-message');
    expect(messages[0].content.map((item: { type: string }) => item.type)).toEqual([
      'intermediate_text',
      'tool_invocation',
      'text',
    ]);
    expect(messages[0].content[0].text).toBe('Okay, I’ll run a quick calculation with some sample values now.');
    expect(messages[0].content[2].text).toBe('The result is 20.');
  });

  it('keeps unlabeled text before a later tool invocation in live state', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-keyed-final-text'));
    fireEvent.click(screen.getByText('add-tool-only'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0].content.map((item: { type: string }) => item.type)).toEqual([
      'text',
      'tool_invocation',
    ]);
    expect(messages[0].content[0].text).toBe('Final answer');
  });

  it('removes empty streaming assistant placeholders when settling them', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));

    expect(screen.getByTestId('message-count').textContent).toBe('1');

    fireEvent.click(screen.getByText('settle'));

    expect(screen.getByTestId('message-count').textContent).toBe('0');
    expect(screen.getByTestId('latest-message').textContent).toBe('null');
  });

  it('preserves visible partial assistant output when settling streaming state', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-text'));
    fireEvent.click(screen.getByText('settle'));

    expect(screen.getByTestId('message-count').textContent).toBe('1');
    expect(screen.getByTestId('latest-message').textContent).toContain('Partial');
    expect(screen.getByTestId('latest-message').textContent).toContain('"isStreaming":false');
  });

  it('stores intermediate text as content inside the streaming assistant message', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-intermediate-text'));

    expect(screen.getByTestId('message-count').textContent).toBe('1');
    expect(screen.getByTestId('latest-message').textContent).toContain('Scanning files');
    expect(screen.getByTestId('latest-message').textContent).toContain('"type":"intermediate_text"');
  });

  it('reclassifies keyed streamed text as intermediate in place', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-pre-tool-text'));
    fireEvent.click(screen.getByText('reclassify-pre-tool-text'));

    const latestMessage = JSON.parse(screen.getByTestId('latest-message').textContent ?? '{}');

    expect(latestMessage.content).toEqual([{
      type: 'intermediate_text',
      contentItemId: 'gaia_text_1',
      text: 'Preparing the tool call.',
    }]);
  });

  it('reactivates an intermediate-only assistant message instead of duplicating it after approval', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-intermediate-text'));
    fireEvent.click(screen.getByText('settle'));
    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-text'));

    expect(screen.getByTestId('message-count').textContent).toBe('1');
    expect(screen.getByTestId('latest-message').textContent).toContain('Scanning files');
    expect(screen.getByTestId('latest-message').textContent).toContain('Partial');
    expect(screen.getByTestId('latest-message').textContent).toContain('"isStreaming":true');
  });

  it('appends a new streaming assistant after a newer user instead of reactivating the previous incomplete assistant', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-tool-only'));
    fireEvent.click(screen.getByText('settle'));
    fireEvent.click(screen.getByText('add-user'));
    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('complete-text-only'));

    const latestMessage = JSON.parse(screen.getByTestId('latest-message').textContent ?? '{}');
    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(screen.getByTestId('message-count').textContent).toBe('3');
    expect(messages.map((message: any) => message.role)).toEqual(['assistant', 'user', 'assistant']);
    expect(messages[1]).toEqual(expect.objectContaining({
      role: 'user',
      content: [{ type: 'text', text: 'again' }],
    }));
    expect(latestMessage).toEqual(expect.objectContaining({
      role: 'assistant',
      content: [{ type: 'text', text: 'Final answer' }],
      isStreaming: false,
    }));
  });

  it('promotes an id-less completed REST run row when canonical result identity arrives', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('complete-text-only'));
    fireEvent.click(screen.getByText('complete-canonical-text-with-id'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0]).toEqual(expect.objectContaining({
      id: 'assistant-result-1',
      sequence: 42,
      role: 'assistant',
      isStreaming: false,
      content: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Canonical answer' }],
    }));
  });

  it('inserts a late realtime user transcript before the active streaming assistant', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-intermediate-text'));
    fireEvent.click(screen.getByText('add-user'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages.map((message: any) => message.role)).toEqual(['user', 'assistant']);
    expect(messages[0]).toEqual(expect.objectContaining({
      role: 'user',
      content: [{ type: 'text', text: 'again' }],
    }));
    expect(messages[1]).toEqual(expect.objectContaining({
      role: 'assistant',
      isStreaming: true,
    }));
  });

  it('does not add a combined completed intermediate item when ordered chunks already represent it', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-first-chunk'));
    fireEvent.click(screen.getByText('add-second-chunk'));
    fireEvent.click(screen.getByText('complete-combined-chunks'));

    const latestMessage = JSON.parse(screen.getByTestId('latest-message').textContent ?? '{}');
    const intermediateItems = latestMessage.content.filter((item: any) => item.type === 'intermediate_text');

    expect(intermediateItems).toHaveLength(2);
    expect(intermediateItems.map((item: any) => item.text)).toEqual(['First chunk', 'Second chunk']);
  });

  it('preserves streamed reasoning when final completion only contains answer text', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-reasoning'));
    fireEvent.click(screen.getByText('complete-text-only'));

    const latestMessage = JSON.parse(screen.getByTestId('latest-message').textContent ?? '{}');

    expect(latestMessage.reasoningText).toBeUndefined();
    expect(latestMessage.content).toEqual([
      { type: 'reasoning_text', text: 'Thinking through approval state' },
      { type: 'text', text: 'Final answer' },
    ]);
  });

  it('appends reasoning content items as separate ordered blocks', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-first-reasoning-item'));
    fireEvent.click(screen.getByText('add-intermediate-text'));
    fireEvent.click(screen.getByText('add-second-reasoning-item'));

    const latestMessage = JSON.parse(screen.getByTestId('latest-message').textContent ?? '{}');

    expect(latestMessage.content).toEqual([
      { type: 'reasoning_text', text: 'First reasoning block' },
      { type: 'intermediate_text', text: 'Scanning files' },
      { type: 'reasoning_text', text: 'Second reasoning block' },
    ]);
  });

  it('does not duplicate streamed reasoning blocks when final content includes them', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-first-reasoning-item'));
    fireEvent.click(screen.getByText('add-second-reasoning-item'));
    fireEvent.click(screen.getByText('complete-with-reasoning-items'));

    const latestMessage = JSON.parse(screen.getByTestId('latest-message').textContent ?? '{}');
    const reasoningItems = latestMessage.content.filter((item: any) => item.type === 'reasoning_text');

    expect(reasoningItems).toEqual([
      { type: 'reasoning_text', text: 'First reasoning block' },
      { type: 'reasoning_text', text: 'Second reasoning block' },
    ]);
    expect(latestMessage.content).toEqual([
      { type: 'reasoning_text', text: 'First reasoning block' },
      { type: 'reasoning_text', text: 'Second reasoning block' },
      { type: 'text', text: 'Final answer' },
    ]);
  });

  it('preserves keyed reasoning across tool-heavy run streaming and completion', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-run-first-tool'));
    fireEvent.click(screen.getByText('add-keyed-first-reasoning-item'));
    fireEvent.click(screen.getByText('add-run-second-tool'));

    let latestMessage = JSON.parse(screen.getByTestId('latest-message').textContent ?? '{}');

    expect(latestMessage.content).toEqual([
      { type: 'tool_invocation', toolInvocationId: 'run-tool-1', contentItemId: 'run-tool-content-1', toolId: 'localAgent', functionName: 'local_agent_get_display_info', status: 'completed' },
      { type: 'reasoning_text', contentItemId: 'reasoning-1', text: 'First reasoning block' },
      { type: 'tool_invocation', toolInvocationId: 'run-tool-2', contentItemId: 'run-tool-content-2', toolId: 'localAgent', functionName: 'local_agent_take_screenshot', status: 'completed' },
    ]);

    fireEvent.click(screen.getByText('complete-run-tools-reasoning'));
    latestMessage = JSON.parse(screen.getByTestId('latest-message').textContent ?? '{}');

    expect(latestMessage).toEqual(expect.objectContaining({
      id: 'assistant-run-tools-reasoning',
      isStreaming: false,
    }));
    expect(latestMessage.content).toEqual(expect.arrayContaining([
      { type: 'tool_invocation', toolInvocationId: 'run-tool-1', contentItemId: 'run-tool-content-1', toolId: 'localAgent', functionName: 'local_agent_get_display_info', status: 'completed' },
      { type: 'reasoning_text', contentItemId: 'reasoning-1', text: 'First reasoning block' },
      { type: 'tool_invocation', toolInvocationId: 'run-tool-2', contentItemId: 'run-tool-content-2', toolId: 'localAgent', functionName: 'local_agent_take_screenshot', status: 'completed' },
      { type: 'text', contentItemId: 'gaia_text_1', text: 'Final answer' },
    ]));
    expect(latestMessage.content.filter((item: { type: string }) => item.type === 'reasoning_text')).toEqual([
      { type: 'reasoning_text', contentItemId: 'reasoning-1', text: 'First reasoning block' },
    ]);
  });

  it('atomically promotes transient reasoning to finalized reasoning content', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-reasoning'));
    fireEvent.click(screen.getByText('add-first-reasoning-item'));
    fireEvent.click(screen.getByText('add-first-reasoning-item'));

    const latestMessage = JSON.parse(screen.getByTestId('latest-message').textContent ?? '{}');

    expect(latestMessage.reasoningText).toBeUndefined();
    expect(latestMessage.content).toEqual([
      { type: 'reasoning_text', text: 'First reasoning block' },
    ]);
  });

  it('clears transient reasoning when a finalized reasoning item already represents it', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('add-keyed-first-reasoning-item'));
    fireEvent.click(screen.getByText('add-duplicate-transient-reasoning'));

    const latestMessage = JSON.parse(screen.getByTestId('latest-message').textContent ?? '{}');

    expect(latestMessage.reasoningText).toBeUndefined();
    expect(latestMessage.content).toEqual([
      { type: 'reasoning_text', contentItemId: 'reasoning-1', text: 'First reasoning block' },
    ]);
  });

  it('removes a transient streaming duplicate when completion matches an existing persisted message', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-empty'));
    fireEvent.click(screen.getByText('complete-keyed-text-with-id'));
    fireEvent.click(screen.getByText('add-keyed-final-text'));
    fireEvent.click(screen.getByText('complete-keyed-text-with-id'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0]).toEqual(expect.objectContaining({
      id: 'assistant-1',
      role: 'assistant',
      isStreaming: false,
      content: [{ type: 'text', contentItemId: 'gaia_text_1', text: 'Final answer' }],
    }));
  });

  it('places metadata-keyed user transcript before assistant even when assistant arrives first', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-metadata-assistant'));
    fireEvent.click(screen.getByText('add-metadata-user'));
    fireEvent.click(screen.getByText('update-metadata-user'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages.map((message: any) => message.role)).toEqual(['user', 'assistant']);
    expect(messages[0]).toEqual(expect.objectContaining({
      role: 'user',
    }));
    expect(messages[0].realtime?.source).toEqual(expect.objectContaining({
      sessionId: 'rt-session-1',
      timelineItemId: 'item-user-1',
      contentItemId: 'content-user-1',
      turnId: 'interaction-1',
    }));
    expect(messages[0].content).toEqual([{ type: 'text', contentItemId: 'content-user-1', text: 'what is the weather tomorrow?' }]);
    expect(messages[1]).toEqual(expect.objectContaining({
      role: 'assistant',
    }));
    expect(messages[1].realtime?.source).toEqual(expect.objectContaining({
      sessionId: 'rt-session-1',
      timelineItemId: 'item-assistant-1',
      contentItemId: 'content-assistant-1',
      turnId: 'interaction-1',
    }));
  });

  it('uses realtime previous item links when a user transcript finalizes after assistant text', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-previous-linked-assistant'));
    fireEvent.click(screen.getByText('add-late-previous-user'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages.map((message: any) => message.role)).toEqual(['user', 'assistant']);
    expect(messages[0]).toEqual(expect.objectContaining({
      role: 'user',
      realtimeReceivedSequence: 5,
      realtimePreviousItemId: null,
    }));
    expect(messages[0].realtime?.source).toEqual(expect.objectContaining({
      timelineItemId: 'item-user-late',
      turnId: 'interaction-late',
    }));
    expect(messages[1]).toEqual(expect.objectContaining({
      role: 'assistant',
      realtimeReceivedSequence: 2,
      realtimePreviousItemId: 'item-user-late',
    }));
    expect(messages[1].realtime?.source).toEqual(expect.objectContaining({
      timelineItemId: 'item-assistant-after-late-user',
      turnId: 'interaction-late',
    }));
  });

  it('keeps reconnected realtime turns visible when their previous item is hidden replay history', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-old-persisted-user'));
    fireEvent.click(screen.getByText('add-hidden-anchor-user'));
    fireEvent.click(screen.getByText('add-hidden-anchor-assistant'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages.map((message: any) => message.role)).toEqual(['user', 'user', 'assistant']);
    expect(messages[1]).toEqual(expect.objectContaining({
      role: 'user',
      content: [{ type: 'text', contentItemId: 'content-user-reconnect', text: 'reconnected user turn' }],
      realtimePreviousItemId: 'item-hidden-history',
    }));
    expect(messages[2]).toEqual(expect.objectContaining({
      role: 'assistant',
      content: [{ type: 'text', contentItemId: 'content-assistant-reconnect', text: 'Visible reconnect assistant.' }],
      realtimePreviousItemId: 'item-user-reconnect',
    }));
  });

  it('does not split an earlier realtime turn when a later user points at that user item', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-metadata-user'));
    fireEvent.click(screen.getByText('add-metadata-assistant'));
    fireEvent.click(screen.getByText('add-second-user-after-first-anchor'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages.map((message: any) => message.content[0]?.text)).toEqual([
      'what is the weather?',
      'It is sunny.',
      'can you tell me a joke?',
    ]);
    expect(messages[2]).toEqual(expect.objectContaining({
      role: 'user',
      realtimePreviousItemId: 'item-user-1',
    }));
  });

  it('appends reconnect turns after old realtime session messages even with lower received sequence', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-old-realtime-user'));
    fireEvent.click(screen.getByText('add-old-realtime-assistant'));
    fireEvent.click(screen.getByText('add-new-reconnect-user'));
    fireEvent.click(screen.getByText('add-new-reconnect-assistant'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages.map((message: any) => message.content[0]?.text)).toEqual([
      'old realtime user',
      'Old realtime assistant.',
      'new reconnect user',
      'New reconnect assistant.',
    ]);
    expect(messages[2]).toEqual(expect.objectContaining({
      role: 'user',
      realtimeReceivedSequence: 11,
    }));
    expect(messages[2].realtime?.source).toEqual(expect.objectContaining({
      sessionId: 'rt-session-new',
      timelineItemId: 'item-new-user',
    }));
    expect(messages[3]).toEqual(expect.objectContaining({
      role: 'assistant',
      realtimeReceivedSequence: 27,
      realtimePreviousItemId: 'item-new-user',
    }));
  });

  it('keeps assistant after a registered realtime user placeholder when transcript finalizes', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('register-user-placeholder'));
    fireEvent.click(screen.getByText('add-placeholder-child-assistant'));
    fireEvent.click(screen.getByText('finalize-user-placeholder'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages.map((message: any) => message.role)).toEqual(['user', 'assistant']);
    expect(messages[0]).toEqual(expect.objectContaining({
      role: 'user',
      content: [{ type: 'text', contentItemId: 'content-user-placeholder', text: 'placeholder became text' }],
    }));
    expect(messages[1]).toEqual(expect.objectContaining({
      role: 'assistant',
      realtimePreviousItemId: 'item-user-placeholder',
    }));
  });

  it('keeps assistant-only realtime turns visible after an empty transcript placeholder is removed', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('register-user-placeholder'));
    fireEvent.click(screen.getByText('add-placeholder-child-assistant'));
    fireEvent.click(screen.getByText('remove-user-placeholder'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0]).toEqual(expect.objectContaining({
      role: 'assistant',
      content: [{ type: 'text', contentItemId: 'content-assistant-placeholder', text: 'Waiting on transcript order.' }],
      realtimePreviousItemId: 'item-user-placeholder',
    }));
  });

  it('removes repeated intermediate text when final realtime text already includes it', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-duplicate-prefix-intermediate'));
    fireEvent.click(screen.getByText('add-duplicate-prefix-tool'));
    fireEvent.click(screen.getByText('add-duplicate-prefix-final'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0].content.map((item: { type: string }) => item.type)).toEqual(['tool_invocation', 'text']);
    expect(messages[0].content[1]).toEqual({
      type: 'text',
      contentItemId: 'content-duplicate-prefix-final',
      text: 'Sure, I’ll check the weather again for Monroe, Michigan. It’s still around 88 degrees Fahrenheit with cloudy skies.',
    });
  });

  it('projects realtime intermediate and final assistant content into one interaction message', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-realtime-intermediate'));
    fireEvent.click(screen.getByText('add-realtime-final-stream'));

    const streamedMessages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(streamedMessages).toHaveLength(1);
    expect(streamedMessages[0].content).toEqual([
      { type: 'intermediate_text', contentItemId: 'content-commentary-1', text: 'Let me spin another little tale for you.' },
      { type: 'text', contentItemId: 'content-final-1', text: 'GAIA here. Once upon a time...' },
    ]);

    fireEvent.click(screen.getByText('complete-realtime-final-with-intermediate'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0]).toEqual(expect.objectContaining({
      id: 'assistant-final-1',
      role: 'assistant',
      isStreaming: false,
    }));
    expect(messages[0].content).toEqual([
      { type: 'intermediate_text', contentItemId: 'content-commentary-1', text: 'Let me spin another little tale for you.' },
      { type: 'text', contentItemId: 'content-final-1', text: 'GAIA here. Once upon a time...' },
    ]);
  });

  it('removes represented transient intermediate content when a completed realtime assistant message inserts', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-realtime-intermediate'));
    fireEvent.click(screen.getByText('complete-realtime-final-with-intermediate'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0]).toEqual(expect.objectContaining({
      id: 'assistant-final-1',
      role: 'assistant',
      isStreaming: false,
    }));
    expect(messages[0].content).toEqual([
      { type: 'intermediate_text', contentItemId: 'content-commentary-1', text: 'Let me spin another little tale for you.' },
      { type: 'text', contentItemId: 'content-final-1', text: 'GAIA here. Once upon a time...' },
    ]);
  });

  it('keeps xAI pending approval text, tool, and prompt in one transient live row', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('stream-xai-live-approval-prelude'));
    fireEvent.click(screen.getByText('add-xai-live-approval-tool'));
    fireEvent.click(screen.getByText('stream-xai-live-approval-prompt'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0]).toEqual(expect.objectContaining({
      role: 'assistant',
      isStreaming: true,
    }));
    expect(messages[0].content).toEqual([
      { type: 'text', contentItemId: 'content-xai-live-prelude', text: 'Got it, I will call the calculator.' },
      { type: 'tool_invocation', toolInvocationId: 'tool-xai-live-approval', contentItemId: 'content-xai-live-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'requires_approval' },
      { type: 'text', contentItemId: 'content-xai-live-prompt', text: 'Please approve or deny this action.' },
    ]);
  });

  it('appends late approval prompt text to a settled open approval row', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('complete-open-approval-tool-only'));
    fireEvent.click(screen.getByText('stream-open-approval-prompt'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0]).toEqual(expect.objectContaining({
      id: 'assistant-open-approval',
      role: 'assistant',
      isStreaming: false,
    }));
    expect(messages[0].content).toEqual([
      { type: 'tool_invocation', toolInvocationId: 'tool-open-approval', contentItemId: 'content-open-approval-tool', toolId: 'approval_demo', functionName: 'approval_required_calculator', status: 'requires_approval' },
      { type: 'text', contentItemId: 'content-open-approval-prompt', text: 'Please approve or deny this action.' },
    ]);
  });

  it('appends late approval prompt text when a pending approval card has a completed tool status', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('complete-open-completed-pending-approval-tool'));
    fireEvent.click(screen.getByText('stream-open-approval-prompt'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0].content[0]).toEqual(expect.objectContaining({
      type: 'tool_invocation',
      toolInvocationId: 'tool-open-approval',
      status: 'completed',
      pendingApproval: expect.objectContaining({ status: 'pending' }),
    }));
    expect(messages[0].content[1]).toEqual({
      type: 'text',
      contentItemId: 'content-open-approval-prompt',
      text: 'Please approve or deny this action.',
    });
  });

  it('folds prior same-interaction intermediate-only rows into later live tool approval content', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-order-intermediate-after-tool'));
    fireEvent.click(screen.getByText('settle'));
    fireEvent.click(screen.getByText('add-order-second-intermediate'));
    fireEvent.click(screen.getByText('add-order-live-approval-tool'));
    fireEvent.click(screen.getByText('add-order-live-approval-prompt'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(1);
    expect(messages[0].content).toEqual([
      { type: 'intermediate_text', contentItemId: 'content-order-intermediate', text: 'Okay, I’ll run a quick calculation with some sample values now.' },
      { type: 'intermediate_text', contentItemId: 'content-order-second-intermediate', text: 'Got it, I’ll run that now with some simple numbers.' },
      expect.objectContaining({ type: 'tool_invocation', toolInvocationId: 'tool-order-live-approval', status: 'requires_approval' }),
      { type: 'text', contentItemId: 'content-order-live-prompt', text: 'Please approve or deny it.' },
    ]);
  });

  it.each(['completed', 'cancelled'] as const)('keeps xAI final post-approval text separate after the approval tool is %s', status => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('stream-xai-live-approval-prelude'));
    fireEvent.click(screen.getByText('add-xai-live-approval-tool'));
    fireEvent.click(screen.getByText('stream-xai-live-approval-prompt'));
    fireEvent.click(screen.getByText(status === 'cancelled' ? 'cancel-xai-live-approval-tool' : 'complete-xai-live-approval-tool'));
    fireEvent.click(screen.getByText('stream-xai-live-post-approval-final'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages).toHaveLength(2);
    expect(messages[0].content).toEqual([
      { type: 'text', contentItemId: 'content-xai-live-prelude', text: 'Got it, I will call the calculator.' },
      {
        type: 'tool_invocation',
        toolInvocationId: 'tool-xai-live-approval',
        contentItemId: 'content-xai-live-tool',
        toolId: 'approval_demo',
        functionName: 'approval_required_calculator',
        status
      },
      { type: 'text', contentItemId: 'content-xai-live-prompt', text: 'Please approve or deny this action.' },
    ]);
    expect(messages[1].content).toEqual([
      { type: 'text', contentItemId: 'content-xai-live-final', text: 'The calculator result is ready.' },
    ]);
  });

  it('places realtime tool updates after the user in the same interaction even when sequence is stale', () => {
    render(
      <MessagesProvider>
        <TestProbe />
      </MessagesProvider>,
    );

    fireEvent.click(screen.getByText('add-metadata-user'));
    fireEvent.click(screen.getByText('add-metadata-assistant'));
    fireEvent.click(screen.getByText('add-approval-user'));
    fireEvent.click(screen.getByText('add-approval-tool-with-low-sequence'));

    const messages = JSON.parse(screen.getByTestId('messages').textContent ?? '[]');

    expect(messages.map((message: any) => message.content[0]?.text ?? message.content[0]?.functionName)).toEqual([
      'what is the weather?',
      'It is sunny.',
      'I approve.',
      'approval_required_calculator',
    ]);
    expect(messages[3]).toEqual(expect.objectContaining({
      role: 'assistant',
      realtimeReceivedSequence: 1,
    }));
    expect(messages[3].realtime?.source).toEqual(expect.objectContaining({
      timelineItemId: 'item-approval-tool',
      turnId: 'interaction-approval',
    }));
  });

});
