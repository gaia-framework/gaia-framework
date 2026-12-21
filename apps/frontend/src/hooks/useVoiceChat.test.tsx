import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { useVoiceChat } from './useVoiceChat';

const connectMock = vi.fn();
const closeMock = vi.fn();
const sendJsonMessageMock = vi.fn();
const sendRawMessageMock = vi.fn();
const sendBinaryMessageMock = vi.fn();
const startRecordingMock = vi.fn();
const stopRecordingMock = vi.fn();
const playAudioFromBase64Mock = vi.fn();
const clearPlayerMock = vi.fn();
const waitForPlaybackCompletionMock = vi.fn();
const registerRealtimeMessageItemMock = vi.fn();
const addUserMessageMock = vi.fn();
const removeRealtimeMessageItemMock = vi.fn();
const updateStreamingAssistantMessageMock = vi.fn();
const updateStreamingAssistantContentItemMock = vi.fn();
const completeStreamingAssistantMessageMock = vi.fn();
const capturedWebSocketProps: { current: any } = { current: null };
const voiceSettings: { showToolInvocations: boolean | undefined } = { showToolInvocations: true };

vi.mock('./audio/useAudioSession', () => ({
  useAudioSession: (props: any) => {
    void props;
    return {
      startRecording: startRecordingMock,
      stopRecording: stopRecordingMock,
      playAudioFromBase64: playAudioFromBase64Mock,
      clearPlayer: clearPlayerMock,
      waitForPlaybackCompletion: waitForPlaybackCompletionMock,
    };
  },
}));

vi.mock('./useWebSocket', () => ({
  useWebSocket: (props: any) => {
    capturedWebSocketProps.current = props;
    return {
      connect: connectMock,
      close: closeMock,
      sendJsonMessage: sendJsonMessageMock,
      sendRawMessage: sendRawMessageMock,
      sendBinaryMessage: sendBinaryMessageMock,
    };
  },
}));

vi.mock('./useAuth', () => ({
  useAuth: () => ({ accessToken: 'token-123' }),
}));

vi.mock('./useServices', () => ({ useServices: () => ({ realtimeService: {} }) }));

vi.mock('./useSettings', () => ({
  useSettings: () => ({
    settings: {
      instructions: 'Answer in haiku form',
      enabledTools: { open_url: true, take_screenshot: false, present_ui: true, interactiveAnswers: true },
      realtimeUseCustomInstructions: true,
      realtimeUseSelectedTools: true,
      realtimeVoice: 'marin',
      streamingEnabled: true,
      showIntermediateMessages: true,
      showReasoningText: true,
      showToolInvocations: voiceSettings.showToolInvocations,
    },
  }),
}));

vi.mock('./useMessages', () => ({
  useMessages: () => ({
    messages: new Map(),
    registerRealtimeMessageItem: registerRealtimeMessageItemMock,
    removeRealtimeMessageItem: removeRealtimeMessageItemMock,
    addUserMessage: addUserMessageMock,
    updateStreamingAssistantMessage: updateStreamingAssistantMessageMock,
    updateStreamingAssistantContentItem: updateStreamingAssistantContentItemMock,
    completeStreamingAssistantMessage: completeStreamingAssistantMessageMock,
  }),
}));

function HookHarness({
  conversationId,
  sessionInstructions,
  onRealtimeMessagePersisted,
}: {
  conversationId?: string | null;
  sessionInstructions?: string;
  onRealtimeMessagePersisted?: (role: 'user' | 'assistant', sequence?: number | null) => void;
}) {
  const resolvedConversationId = conversationId === null ? undefined : conversationId ?? 'conversation-1';
  const voiceChat = useVoiceChat({
    backendUrl: 'ws://localhost:3001/realtime',
    initialPlatform: 'openai',
    isActive: false,
    conversationId: resolvedConversationId,
    sessionInstructions,
    onRealtimeMessagePersisted,
  });

  return (
    <>
      <button onClick={voiceChat.startSession}>Start</button>
      <button onClick={voiceChat.endSession}>End</button>
      <button onClick={() => voiceChat.submitToolApprovalDecision('approval-1', 'approve')}>Approve Tool</button>
      <div data-testid="connection-status">{voiceChat.connectionStatus}</div>
      <div data-testid="transcript">{voiceChat.transcript}</div>
      <div data-testid="effective-model">{voiceChat.effectiveModel}</div>
      <div data-testid="realtime-session">{voiceChat.realtimeSessionId}</div>
    </>
  );
}

describe('useVoiceChat', () => {
  it.each(['conversation.entry.completed', 'conversation.message.persisted'].flatMap(type => [
    [type, false], [type, undefined],
  ] as const))('settles realtime tool rows on %s with showToolInvocations=%s', async (type, showTools) => {
    voiceSettings.showToolInvocations = showTools;
    render(<HookHarness />);
    fireEvent.click(screen.getByText('Start'));
    await waitFor(() => expect(connectMock).toHaveBeenCalledTimes(1));
    const source = { sessionId: 'session', timelineItemId: 'item', entryId: 'entry', turnId: 'turn' };
    act(() => capturedWebSocketProps.current.onTextMessage(JSON.stringify({ type, ...source, entryStatus: 'failed',
      message: { id: 'message', role: 'assistant', conversationId: 'conversation-1',
        content: [{ type: 'tool_invocation', toolInvocationId: 'diagnostic', functionName: 'lookup', status: 'completed' }],
        realtime: { source } } })));
    if (showTools === false) {
      expect(completeStreamingAssistantMessageMock).not.toHaveBeenCalled();
      expect(removeRealtimeMessageItemMock).toHaveBeenCalledWith('conversation-1', expect.objectContaining({ timelineItemId: 'item' }));
    } else {
      expect(completeStreamingAssistantMessageMock).toHaveBeenCalledWith(
        [expect.objectContaining({ toolInvocationId: 'diagnostic' })], 'conversation-1', expect.anything());
      expect(removeRealtimeMessageItemMock).not.toHaveBeenCalled();
    }
  });
  it('renders Google canonical input and output incrementally and reconciles durable identities', async () => {
    render(<HookHarness />);
    fireEvent.click(screen.getByText('Start'));
    await waitFor(() => expect(connectMock).toHaveBeenCalledTimes(1));
    const source = (role: string) => ({
      sessionId: 'google-logical-session', turnId: 'google-turn', entryId: `google-${role}`,
      timelineItemId: `google-item-${role}`, contentItemId: `google-content-${role}`,
      role, entryRole: role, entryIndex: role === 'user' ? 0 : 1,
    });
    const send = (event: object) => capturedWebSocketProps.current?.onTextMessage(JSON.stringify(event));
    act(() => {
      for (const [role, delta] of [['user', 'Hello'], ['assistant', 'Hi'], ['user', ' Google'], ['assistant', ' there']]) {
        send({ type: 'conversation.entry.delta', ...source(role), contentType: 'text', delta });
      }
      send({ type: 'response.output_audio_transcript.delta', ...source('assistant'), delta: 'Hi there' });
    });
    expect(addUserMessageMock).toHaveBeenLastCalledWith('Hello Google', 'conversation-1', undefined, expect.objectContaining({ entryId: 'google-user' }));
    expect(updateStreamingAssistantMessageMock).toHaveBeenCalledTimes(2);
    expect(updateStreamingAssistantMessageMock).toHaveBeenLastCalledWith('conversation-1', 'Hi there', expect.objectContaining({ entryId: 'google-assistant' }));
    expect(completeStreamingAssistantMessageMock).not.toHaveBeenCalled();
    act(() => {
      for (const [role, text, sequence] of [['user', 'Hello Google', 1], ['assistant', 'Hi there', 2]] as const) {
        send({ type: 'conversation.message.persisted', ...source(role), message: {
          id: `database-${role}`, role, sequence, conversationId: 'conversation-1',
          content: [{ type: 'text', text, contentItemId: `google-content-${role}` }], realtime: { source: source(role) },
        } });
      }
      capturedWebSocketProps.current?.onClose('Call ended');
    });
    expect(addUserMessageMock).toHaveBeenLastCalledWith('Hello Google', 'conversation-1', undefined, expect.objectContaining({ messageId: 'database-user', sequence: 1, entryId: 'google-user' }));
    expect(completeStreamingAssistantMessageMock).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ text: 'Hi there' })]), 'conversation-1', expect.objectContaining({ messageId: 'database-assistant', sequence: 2, entryId: 'google-assistant' }));
    expect(removeRealtimeMessageItemMock).not.toHaveBeenCalled();
  });
  for (const action of ['disconnect', 'end']) it(`clears the effective model on ${action}`, () => {
    render(<HookHarness />);
    act(() => capturedWebSocketProps.current.onTextMessage(JSON.stringify({ type: 'realtime.model', provider: 'google', model: 'gemini-4-live', voice: 'Aoede' })));
    expect(screen.getByTestId('effective-model').textContent).toBe('gemini-4-live');
    if (action === 'disconnect') act(() => capturedWebSocketProps.current.onClose('closed'));
    else fireEvent.click(screen.getByText('End'));
    expect(screen.getByTestId('effective-model').textContent).toBe('');
  });
  it('binds native approval controls to the current canonical session and clears them on disconnect', () => {
    render(<HookHarness />);
    act(() => capturedWebSocketProps.current.onTextMessage(JSON.stringify({
      type: 'conversation.entry.created', sessionId: 'rt:session:google', entryId: 'rt:entry:calculator',
      entryRole: 'assistant', role: 'assistant',
    })));
    expect(screen.getByTestId('realtime-session')).toHaveTextContent('rt:session:google');
    act(() => capturedWebSocketProps.current.onClose('Closed'));
    expect(screen.getByTestId('realtime-session')).toBeEmptyDOMElement();
  });

  it('keeps the transcript and microphone alive across provider resumption', () => {
    render(<HookHarness />);
    act(() => {
      for (const event of [
        { type: 'realtime.configured' },
        { type: 'response.output_audio_transcript.delta', delta: 'Remembered words.' },
        { type: 'realtime.reconnecting', provider: 'google' },
      ]) capturedWebSocketProps.current.onTextMessage(JSON.stringify(event));
    });
    expect(screen.getByTestId('connection-status').textContent).toBe('Reconnecting');
    expect(screen.getByTestId('transcript').textContent).toBe('Remembered words.');
    act(() => capturedWebSocketProps.current.onTextMessage(JSON.stringify({ type: 'realtime.resumed', provider: 'google', model: 'gemini-4-live', voice: 'Aoede' })));
    expect(screen.getByTestId('effective-model').textContent).toBe('gemini-4-live');
    expect(screen.getByTestId('connection-status').textContent).toBe('Ready');
    expect(startRecordingMock).toHaveBeenCalledTimes(1);
    expect(stopRecordingMock).not.toHaveBeenCalled();
    expect(closeMock).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    voiceSettings.showToolInvocations = true;
    waitForPlaybackCompletionMock.mockResolvedValue('completed');
    connectMock.mockImplementation(() => {
      capturedWebSocketProps.current?.onOpen();
    });
  });

  it('sends realtime.configure from settings before recording starts', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    expect(sendJsonMessageMock).toHaveBeenCalledWith({
      type: 'realtime.configure',
      payload: {
        useAudio: true,
        useUserInstructions: true,
        tools: [{ name: 'open_url' }],
        voice: 'marin',
      },
    });
    expect(startRecordingMock).not.toHaveBeenCalled();

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({ type: 'realtime.configured' }));
    });

    expect(startRecordingMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('connection-status').textContent).toBe('Ready');
  });

  it('prefers call-specific instructions over saved settings when provided', async () => {
    render(<HookHarness sessionInstructions="Act like JARVIS and keep responses concise." />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    expect(sendJsonMessageMock).toHaveBeenCalledWith({
      type: 'realtime.configure',
      payload: {
        useAudio: true,
        instructions: 'Act like JARVIS and keep responses concise.',
        tools: [{ name: 'open_url' }],
        voice: 'marin',
      },
    });
  });

  it('prefers call-specific realtime voice over saved settings when provided', async () => {
    const VoiceHarness = () => {
      const voiceChat = useVoiceChat({
        backendUrl: 'ws://localhost:3001/realtime',
        initialPlatform: 'openai',
        isActive: false,
        conversationId: 'conversation-1',
        sessionVoice: 'cedar',
      });

      return <button onClick={voiceChat.startSession}>Start</button>;
    };

    render(<VoiceHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    expect(sendJsonMessageMock).toHaveBeenCalledWith({
      type: 'realtime.configure',
      payload: {
        useAudio: true,
        useUserInstructions: true,
        tools: [{ name: 'open_url' }],
        voice: 'cedar',
      },
    });
  });

  it('sends realtime tool approval decisions over the active websocket', () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Approve Tool'));

    expect(sendRawMessageMock).toHaveBeenCalledWith(JSON.stringify({
      type: 'realtime.tool_approval_decision',
      approvalRequestId: 'approval-1',
      decision: 'approve',
    }));
  });

  it('reports a socket that closed before sending a decision or typed correction', () => {
    const { result } = renderHook(() => useVoiceChat({ backendUrl: 'ws://localhost/realtime', initialPlatform: 'google', isActive: false }));
    sendRawMessageMock.mockImplementation(() => { throw new Error('Voice connection is not open'); });
    try {
      expect(() => result.current.submitToolApprovalDecision('pending', 'approve')).toThrow('Voice connection is not open');
      expect(() => result.current.sendTextMessage('Actually, multiply by 23')).toThrow('Voice connection is not open');
      expect(result.current.messages).toHaveLength(0);
    } finally {
      sendRawMessageMock.mockReset();
    }
  });

  it('sets Error state when realtime configure returns an error', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'error',
        data: { type: 'insufficient_quota', code: 'insufficient_quota', message: 'You exceeded your current quota.' },
      }));
    });

    expect(screen.getByTestId('connection-status').textContent).toBe('Error');
    expect(stopRecordingMock).toHaveBeenCalledTimes(1);
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it('upserts canonical realtime intermediate text display events', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.delta',
        role: 'assistant',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-commentary-1',
        contentItemId: 'rt:content:intermediate_text:1',
        turnId: 'interaction-1',
        receivedSequence: 2,
        contentType: 'intermediate_text',
        delta: 'Let me check',
      }));
    });

    expect(updateStreamingAssistantMessageMock).toHaveBeenCalledWith('conversation-1', 'Let me check', {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-commentary-1',
      turnId: 'interaction-1',
      receivedSequence: 2,
      contentType: 'intermediate_text',
      contentItemId: 'rt:content:intermediate_text:1',
    });
  });

  it.each([true, undefined])('upserts canonical realtime tools with showToolInvocations=%s', async showTools => {
    voiceSettings.showToolInvocations = showTools;
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.content_item.updated',
        role: 'tool',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-tool-1',
        contentItemId: 'rt:content:tool_invocation:1',
        turnId: 'interaction-1',
        receivedSequence: 3,
        contentItem: {
          type: 'tool_invocation',
          toolInvocationId: 'rt:tool_invocation:1',
          contentItemId: 'rt:content:tool_invocation:1',
          toolId: 'weather',
          functionName: 'get_current_weather',
          status: 'completed',
        },
      }));
    });

    expect(updateStreamingAssistantContentItemMock).toHaveBeenCalledWith('conversation-1', {
      type: 'tool_invocation',
      toolInvocationId: 'rt:tool_invocation:1',
      contentItemId: 'rt:content:tool_invocation:1',
      toolId: 'weather',
      functionName: 'get_current_weather',
      status: 'completed',
    }, {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-tool-1',
      turnId: 'interaction-1',
      receivedSequence: 3,
      contentItemId: 'rt:content:tool_invocation:1',
    });
  });

  it('completes realtime assistant messages when a canonical saved message event arrives', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.completed',
        role: 'assistant',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-assistant-1',
        contentItemId: 'rt:content:text:1',
        turnId: 'interaction-1',
        receivedSequence: 3,
        message: {
          id: 'message-1',
          role: 'assistant',
          content: [
            { type: 'intermediate_text', contentItemId: 'rt:content:intermediate_text:1', text: 'Let me check' },
            { type: 'text', text: 'It is 50 degrees.' },
          ],
        },
      }));
    });

    expect(completeStreamingAssistantMessageMock).toHaveBeenCalledWith([
      { type: 'intermediate_text', contentItemId: 'rt:content:intermediate_text:1', text: 'Let me check' },
      { type: 'text', text: 'It is 50 degrees.' },
    ], 'conversation-1', {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-assistant-1',
      turnId: 'interaction-1',
      receivedSequence: 3,
      contentItemId: 'rt:content:text:1',
      messageId: 'message-1',
    });
  });

  it('uses persisted realtime assistant messages as a live fallback after manual tool approval', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.message.persisted',
        message: {
          id: 'message-final',
          role: 'assistant',
          conversationId: 'conversation-1',
          content: [
            { type: 'text', contentItemId: 'content-final', text: 'Nice, it went through. The result is 35.' },
          ],
          realtime: {
            source: {
              sessionId: 'rt-session-1',
              timelineItemId: 'item-assistant-final',
              contentItemId: 'content-final',
              turnId: 'interaction-final',
            },
          },
        },
      }));
    });

    expect(completeStreamingAssistantMessageMock).toHaveBeenCalledWith([
      { type: 'text', contentItemId: 'content-final', text: 'Nice, it went through. The result is 35.' },
    ], 'conversation-1', {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-assistant-final',
      turnId: 'interaction-final',
      contentItemId: 'content-final',
      messageId: 'message-final',
    });
  });

  it('adds completed user audio transcriptions to the active conversation once', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    const event = JSON.stringify({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'input-item-1',
      transcript: 'Can you make it more dramatic?',
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(event);
      capturedWebSocketProps.current?.onTextMessage(event);
    });

    expect(addUserMessageMock).toHaveBeenCalledTimes(1);
    expect(addUserMessageMock).toHaveBeenCalledWith('Can you make it more dramatic?', 'conversation-1', undefined, {});
  });

  it('removes empty realtime user placeholders when no transcript is produced', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item-noise-user',
        transcript: '',
        role: 'user',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-noise-user',
        contentItemId: 'content-noise-user',
        turnId: 'interaction-noise',
        receivedSequence: 4,
      }));
    });

    expect(removeRealtimeMessageItemMock).toHaveBeenCalledWith('conversation-1', {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-noise-user',
      turnId: 'interaction-noise',
      receivedSequence: 4,
      contentItemId: 'content-noise-user',
    });
    expect(addUserMessageMock).not.toHaveBeenCalled();
  });

  it('streams realtime final answer text from normalized text deltas', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.delta',
        role: 'assistant',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-assistant-1',
        contentItemId: 'rt:content:text:1',
        turnId: 'interaction-1',
        receivedSequence: 1,
        contentType: 'text',
        delta: 'The corridor',
      }));
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.delta',
        role: 'assistant',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-assistant-1',
        contentItemId: 'rt:content:text:1',
        turnId: 'interaction-1',
        receivedSequence: 2,
        contentType: 'text',
        delta: ' breathed.',
      }));
    });

    expect(updateStreamingAssistantMessageMock).toHaveBeenNthCalledWith(1, 'conversation-1', 'The corridor', {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-assistant-1',
      turnId: 'interaction-1',
      receivedSequence: 1,
      contentType: 'text',
      contentItemId: 'rt:content:text:1',
    });
    expect(updateStreamingAssistantMessageMock).toHaveBeenNthCalledWith(2, 'conversation-1', 'The corridor breathed.', {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-assistant-1',
      turnId: 'interaction-1',
      receivedSequence: 2,
      contentType: 'text',
      contentItemId: 'rt:content:text:1',
    });
  });

  it('streams assistant content after manual approval using backend content types', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByText('Approve Tool'));

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.delta',
        role: 'assistant',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-assistant-approval-continuation',
        contentItemId: 'content-approval-progress',
        turnId: 'interaction-approval-continuation',
        receivedSequence: 1,
        contentType: 'intermediate_text',
        delta: 'Thanks, submitting that approval now',
      }));
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.delta',
        role: 'assistant',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-assistant-approval-continuation',
        contentItemId: 'content-approval-progress',
        turnId: 'interaction-approval-continuation',
        receivedSequence: 2,
        contentType: 'intermediate_text',
        delta: '.',
      }));
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.delta',
        role: 'assistant',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-assistant-approval-continuation',
        contentItemId: 'content-approval-final',
        turnId: 'interaction-approval-continuation',
        receivedSequence: 3,
        contentType: 'text',
        delta: 'Approved. The result is 21.',
      }));
    });

    expect(updateStreamingAssistantMessageMock).toHaveBeenNthCalledWith(1, 'conversation-1', 'Thanks, submitting that approval now', {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-assistant-approval-continuation',
      turnId: 'interaction-approval-continuation',
      receivedSequence: 1,
      contentType: 'intermediate_text',
      contentItemId: 'content-approval-progress',
    });
    expect(updateStreamingAssistantMessageMock).toHaveBeenNthCalledWith(2, 'conversation-1', 'Thanks, submitting that approval now.', {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-assistant-approval-continuation',
      turnId: 'interaction-approval-continuation',
      receivedSequence: 2,
      contentType: 'intermediate_text',
      contentItemId: 'content-approval-progress',
    });
    expect(updateStreamingAssistantMessageMock).toHaveBeenNthCalledWith(3, 'conversation-1', 'Approved. The result is 21.', {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-assistant-approval-continuation',
      turnId: 'interaction-approval-continuation',
      receivedSequence: 3,
      contentType: 'text',
      contentItemId: 'content-approval-final',
    });
  });

  it('drives assistant updates from canonical message events when realtime metadata is present', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.delta',
        role: 'assistant',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-assistant-1',
        previousItemId: 'item-user-1',
        contentItemId: 'content-assistant-1',
        turnId: 'interaction-1',
        receivedSequence: 1,
        contentType: 'text',
        delta: 'canonical',
      }));
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.completed',
        role: 'assistant',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-assistant-1',
        contentItemId: 'content-assistant-1',
        turnId: 'interaction-1',
        receivedSequence: 2,
        message: {
          id: 'message-1',
          role: 'assistant',
          content: [{ type: 'text', contentItemId: 'content-assistant-1', text: 'canonical final' }],
        },
      }));
    });

    expect(updateStreamingAssistantMessageMock).toHaveBeenCalledTimes(1);
    expect(updateStreamingAssistantMessageMock).toHaveBeenCalledWith('conversation-1', 'canonical', {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-assistant-1',
      previousItemId: 'item-user-1',
      turnId: 'interaction-1',
      receivedSequence: 1,
      contentType: 'text',
      contentItemId: 'content-assistant-1',
    });
    expect(completeStreamingAssistantMessageMock).toHaveBeenCalledWith([
      { type: 'text', contentItemId: 'content-assistant-1', text: 'canonical final' },
    ], 'conversation-1', {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-assistant-1',
      turnId: 'interaction-1',
      receivedSequence: 2,
      contentItemId: 'content-assistant-1',
      messageId: 'message-1',
    });
  });

  it('registers canonical realtime item placeholders before transcript text arrives', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.created',
        sessionId: 'rt-session-1',
        turnId: 'rt:turn:11111111111111111111111111111111',
        entryId: 'rt:entry:user-1',
        entryRole: 'user',
        entryStatus: 'open',
        entryIndex: 0,
        previousEntryId: null,
        firstTimelineItemId: 'item-user-1',
      }));
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.created',
        sessionId: 'rt-session-1',
        turnId: 'rt:turn:11111111111111111111111111111111',
        entryId: 'rt:entry:assistant-1',
        entryRole: 'assistant',
        entryStatus: 'open',
        entryIndex: 1,
        previousEntryId: 'rt:entry:user-1',
        firstTimelineItemId: 'item-assistant-1',
      }));
    });

    expect(registerRealtimeMessageItemMock).toHaveBeenNthCalledWith(1, 'conversation-1', 'user', {
      sessionId: 'rt-session-1',
      turnId: 'rt:turn:11111111111111111111111111111111',
      entryId: 'rt:entry:user-1',
      entryIndex: 0,
      previousEntryId: null,
      timelineItemId: 'item-user-1',
    });
    expect(registerRealtimeMessageItemMock).toHaveBeenNthCalledWith(2, 'conversation-1', 'assistant', {
      sessionId: 'rt-session-1',
      turnId: 'rt:turn:11111111111111111111111111111111',
      entryId: 'rt:entry:assistant-1',
      entryIndex: 1,
      previousEntryId: 'rt:entry:user-1',
      timelineItemId: 'item-assistant-1',
    });
  });

  it('uses realtime metadata for live user transcript delta and final correction', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.delta',
        role: 'user',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-user-1',
        contentItemId: 'content-user-1',
        turnId: 'interaction-1',
        receivedSequence: 0,
        delta: "what's the",
      }));
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.content_item.updated',
        role: 'user',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-user-1',
        contentItemId: 'content-user-1',
        turnId: 'interaction-1',
        receivedSequence: 1,
        text: "What's the weather tomorrow?",
        status: 'completed',
      }));
    });

    expect(addUserMessageMock).toHaveBeenNthCalledWith(1, "what's the", 'conversation-1', undefined, {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-user-1',
      turnId: 'interaction-1',
      receivedSequence: 0,
      contentItemId: 'content-user-1',
    });
    expect(addUserMessageMock).toHaveBeenNthCalledWith(2, "What's the weather tomorrow?", 'conversation-1', undefined, {
      sessionId: 'rt-session-1',
      timelineItemId: 'item-user-1',
      turnId: 'interaction-1',
      receivedSequence: 1,
      contentItemId: 'content-user-1',
    });
  });

  it('resets canonical realtime state between disconnected voice sessions', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.delta',
        role: 'assistant',
        sessionId: 'rt-session-1',
        timelineItemId: 'item-assistant-1',
        contentItemId: 'content-assistant-1',
        turnId: 'interaction-1',
        receivedSequence: 1,
        contentType: 'text',
        delta: 'First call canonical output.',
      }));
    });

    fireEvent.click(screen.getByText('End'));
    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(2);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'response.output_audio_transcript.delta',
        delta: 'Second call fallback transcript.',
      }));
    });

    expect(screen.getByTestId('transcript').textContent).toBe('Second call fallback transcript.');
  });

  it('clears queued realtime audio when ending the session', async () => {
    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'response.output_audio.delta',
        delta: 'AAAA',
      }));
    });

    expect(playAudioFromBase64Mock).toHaveBeenCalledWith('AAAA');

    fireEvent.click(screen.getByText('End'));

    expect(clearPlayerMock).toHaveBeenCalledTimes(1);
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('connection-status').textContent).toBe('Disconnected');
  });

  describe('realtime playback ownership', () => {
    const send = (event: object) => capturedWebSocketProps.current.onTextMessage(JSON.stringify(event));
    const wait = (responseId: string, continuationId = responseId) => send({
      type: 'realtime.response.continuation.waiting_for_playback',
      responseId,
      continuationId,
      playbackCancellation: true,
    });
    const entry = { entryId: 'a', entryRole: 'assistant', sessionId: 'session' };

    beforeEach(() => {
      render(<HookHarness />);
      playAudioFromBase64Mock.mockResolvedValue(true);
    });

    it('waits for earlier speech before continuing a tool-only reply without response.created', async () => {
      const drain = Promise.withResolvers<'completed'>();
      waitForPlaybackCompletionMock.mockReturnValueOnce(drain.promise);
      act(() => {
        send({ type: 'response.output_audio.delta', response_id: 'spoken', delta: 'AAAA' });
        send({ type: 'response.done', response: { id: 'spoken', status: 'completed' } });
        send({ type: 'response.done', response: { id: 'tool', status: 'completed' } });
        send({ type: 'conversation.entry.created', ...entry });
        wait('tool');
        wait('tool');
      });
      expect(clearPlayerMock).not.toHaveBeenCalled();
      expect(waitForPlaybackCompletionMock).toHaveBeenCalledOnce();
      expect(sendJsonMessageMock).not.toHaveBeenCalled();
      await act(async () => drain.resolve('completed'));
      expect(sendJsonMessageMock.mock.calls).toEqual([[{
        type: 'realtime.response.continuation.playback_completed', continuationId: 'tool',
      }]]);
    });

    it.each(['cancelled', 'failed', 'incomplete', 'interrupted'])(
      'stops %s speech, rejects its late audio and keeps the next reply', async status => {
        await act(async () => {
          send({ type: 'response.created', response: { id: 'one' } });
          send({ type: 'conversation.entry.created', ...entry });
          send({ type: 'response.output_audio.delta', response_id: 'one', delta: 'AAAA' });
          if (status === 'interrupted') send({ type: 'conversation.entry.interrupted', ...entry });
          else send({ type: 'response.done', response: { id: 'one', status } });
          wait('one');
          send({ type: 'response.output_audio.delta', response_id: 'two', delta: 'AQI=' });
          send({ type: 'conversation.entry.interrupted', ...entry });
          send({ type: 'response.done', response: { id: 'one', status: 'failed' } });
          send({ type: 'response.output_audio.delta', response_id: 'one', delta: 'late' });
          send({ type: 'response.output_audio_transcript.delta', response_id: 'one', delta: 'late' });
          send({ type: 'conversation.entry.delta', ...entry, contentItemId: 'content', delta: 'late' });
          wait('two');
        });
        expect(clearPlayerMock).toHaveBeenCalledOnce();
        expect(playAudioFromBase64Mock.mock.calls).toEqual([['AAAA'], ['AQI=']]);
        expect(updateStreamingAssistantMessageMock).not.toHaveBeenCalled();
        expect(screen.getByTestId('transcript')).toBeEmptyDOMElement();
        expect(sendJsonMessageMock.mock.calls).toEqual([
          [{ type: 'realtime.response.continuation.playback_cancelled', continuationId: 'one' }],
          [{ type: 'realtime.response.continuation.playback_completed', continuationId: 'two' }],
        ]);
      },
    );

    it('allows a new approval cue after speech without resuming the interrupted reply', async () => {
      await act(async () => {
        send({ type: 'response.created', response: { id: 'old' } });
        send({ type: 'input_audio_buffer.speech_started' });
        send({ type: 'realtime.response.continuation.waiting_for_playback', continuationId: 'cue',
          reason: 'approval_decision_cue', responseId: null });
        send({ type: 'response.output_audio.delta', response_id: 'old', delta: 'AAAA' });
      });
      expect(playAudioFromBase64Mock).not.toHaveBeenCalled();
      expect(sendJsonMessageMock.mock.calls).toEqual([[{
        type: 'realtime.response.continuation.playback_completed', continuationId: 'cue',
      }]]);
    });

    it('cannot send a stale receipt when the next socket reuses the same continuation ID', async () => {
      const first = Promise.withResolvers<'completed'>();
      waitForPlaybackCompletionMock.mockReturnValueOnce(first.promise);
      await act(async () => {
        wait('one', 'reused');
        capturedWebSocketProps.current.onClose('closed');
        capturedWebSocketProps.current.onOpen();
        wait('two', 'reused');
      });
      sendJsonMessageMock.mockClear();
      await act(async () => first.resolve('completed'));
      expect(sendJsonMessageMock).not.toHaveBeenCalled();
    });
  });

  it('acknowledges realtime continuation only after playback completion', async () => {
    let resolvePlayback: (() => void) | undefined;
    waitForPlaybackCompletionMock.mockReturnValueOnce(new Promise<'completed'>((resolve) => {
      resolvePlayback = () => resolve('completed');
    }));

    render(<HookHarness />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    sendJsonMessageMock.mockClear();

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'realtime.response.continuation.waiting_for_playback',
        continuationId: 'continuation-1',
        responseId: 'resp-1',
        reason: 'tool_outputs_ready',
      }));
    });

    expect(waitForPlaybackCompletionMock).toHaveBeenCalledTimes(1);
    expect(sendJsonMessageMock).not.toHaveBeenCalled();

    await act(async () => {
      resolvePlayback?.();
      await Promise.resolve();
    });

    expect(sendJsonMessageMock).toHaveBeenCalledWith({
      type: 'realtime.response.continuation.playback_completed',
      continuationId: 'continuation-1',
    });

    sendJsonMessageMock.mockClear();

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'realtime.response.continuation.waiting_for_playback',
        continuationId: 'continuation-1',
      }));
    });

    expect(sendJsonMessageMock).not.toHaveBeenCalled();
  });

  it.each(['interrupted', 'timed_out'])('cancels %s playback once only when supported by the peer', async outcome => {
    render(<HookHarness />);
    fireEvent.click(screen.getByText('Start'));
    await waitFor(() => expect(connectMock).toHaveBeenCalledOnce());
    sendJsonMessageMock.mockClear();
    waitForPlaybackCompletionMock.mockResolvedValue(outcome);
    const wait = {
      type: 'realtime.response.continuation.waiting_for_playback',
      continuationId: 'ticket',
      playbackCancellation: true,
    };
    await act(async () => {
      capturedWebSocketProps.current.onTextMessage(JSON.stringify(wait));
      capturedWebSocketProps.current.onTextMessage(JSON.stringify(wait));
      capturedWebSocketProps.current.onTextMessage(JSON.stringify({
        type: wait.type, continuationId: 'older-server',
      }));
      if (outcome === 'interrupted') {
        capturedWebSocketProps.current.onTextMessage(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
      }
    });
    if (outcome === 'interrupted') expect(clearPlayerMock).toHaveBeenCalledOnce();
    expect(waitForPlaybackCompletionMock).toHaveBeenCalledTimes(2);
    expect(sendJsonMessageMock.mock.calls).toEqual([[{
      type: 'realtime.response.continuation.playback_cancelled',
      continuationId: 'ticket',
    }]]);
  });

  it.each(['completed', 'interrupted'])('ignores %s playback from a closed session', async result => {
    let finish: (value: string) => void = () => { throw new Error('Missing playback wait'); };
    waitForPlaybackCompletionMock.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    render(<HookHarness />);
    fireEvent.click(screen.getByText('Start'));
    await waitFor(() => expect(connectMock).toHaveBeenCalledOnce());
    act(() => {
      capturedWebSocketProps.current.onTextMessage(JSON.stringify({
        type: 'realtime.response.continuation.waiting_for_playback',
        continuationId: 'prior-call',
        playbackCancellation: true,
      }));
      capturedWebSocketProps.current.onClose('closed');
    });
    act(() => capturedWebSocketProps.current.onOpen());
    sendJsonMessageMock.mockClear();
    await act(async () => finish(result));
    expect(waitForPlaybackCompletionMock).toHaveBeenCalledOnce();
    expect(sendJsonMessageMock).not.toHaveBeenCalled();
  });

  it('upserts persisted realtime user messages after reconnect', async () => {
    const onRealtimeMessagePersisted = vi.fn();
    render(<HookHarness onRealtimeMessagePersisted={onRealtimeMessagePersisted} />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.delta',
        role: 'user',
        sessionId: 'rt-session-reconnect',
        timelineItemId: 'item-user-reconnect',
        previousItemId: null,
        contentItemId: 'content-user-reconnect',
        turnId: 'interaction-reconnect',
        receivedSequence: 18,
        delta: 'Hey thank you',
      }));
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.message.persisted',
        message: {
          id: 'message-user-reconnect',
          sequence: 41,
          role: 'user',
          conversationId: 'conversation-1',
          content: [
            { type: 'text', contentItemId: 'content-user-reconnect', text: 'Hey thank you very so much, you know' },
          ],
          realtime: {
            source: {
              sessionId: 'rt-session-reconnect',
              timelineItemId: 'item-user-reconnect',
              contentItemId: 'content-user-reconnect',
              turnId: 'interaction-reconnect',
            },
          },
        },
      }));
    });

    expect(addUserMessageMock).toHaveBeenNthCalledWith(1, 'Hey thank you', 'conversation-1', undefined, {
      sessionId: 'rt-session-reconnect',
      timelineItemId: 'item-user-reconnect',
      previousItemId: null,
      turnId: 'interaction-reconnect',
      receivedSequence: 18,
      contentItemId: 'content-user-reconnect',
    });
    expect(addUserMessageMock).toHaveBeenNthCalledWith(2, 'Hey thank you very so much, you know', 'conversation-1', undefined, {
      sessionId: 'rt-session-reconnect',
      timelineItemId: 'item-user-reconnect',
      turnId: 'interaction-reconnect',
      contentItemId: 'content-user-reconnect',
      messageId: 'message-user-reconnect',
      sequence: 41,
    });
    expect(onRealtimeMessagePersisted).toHaveBeenCalledWith('user', 41);
  });

  it('completes assistant messages when role is only present on the saved message', async () => {
    const onRealtimeMessagePersisted = vi.fn();
    render(<HookHarness onRealtimeMessagePersisted={onRealtimeMessagePersisted} />);

    fireEvent.click(screen.getByText('Start'));

    await waitFor(() => {
      expect(connectMock).toHaveBeenCalledTimes(1);
    });

    act(() => {
      capturedWebSocketProps.current?.onTextMessage(JSON.stringify({
        type: 'conversation.entry.completed',
        sessionId: 'rt-session-reconnect',
        timelineItemId: 'item-assistant-reconnect',
        previousItemId: 'item-user-reconnect',
        contentItemId: 'content-assistant-reconnect',
        turnId: 'interaction-reconnect',
        receivedSequence: 19,
        message: {
          id: 'message-assistant-reconnect',
          sequence: 42,
          role: 'assistant',
          conversationId: 'conversation-1',
          content: [
            { type: 'text', contentItemId: 'content-assistant-reconnect', text: 'Here is the answer after reconnect.' },
          ],
        },
      }));
    });

    expect(completeStreamingAssistantMessageMock).toHaveBeenCalledWith([
      { type: 'text', contentItemId: 'content-assistant-reconnect', text: 'Here is the answer after reconnect.' },
    ], 'conversation-1', {
      sessionId: 'rt-session-reconnect',
      timelineItemId: 'item-assistant-reconnect',
      previousItemId: 'item-user-reconnect',
      turnId: 'interaction-reconnect',
      receivedSequence: 19,
      contentItemId: 'content-assistant-reconnect',
      messageId: 'message-assistant-reconnect',
      sequence: 42,
    });
    expect(onRealtimeMessagePersisted).toHaveBeenCalledWith('assistant', 42);
  });
});
