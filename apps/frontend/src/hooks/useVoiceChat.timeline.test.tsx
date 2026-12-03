import { act, cleanup, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MessagesProvider } from '../contexts/MessagesProvider';
import { useMessages } from './useMessages';
import { useVoiceChat } from './useVoiceChat';

const transport = vi.hoisted(() => ({ props: null as any, showTools: true }));
vi.mock('./useWebSocket', () => ({ useWebSocket: (props: unknown) => {
  transport.props = props;
  return { connect: vi.fn(), close: vi.fn(), sendJsonMessage: vi.fn(), sendBinaryMessage: vi.fn() };
} }));
vi.mock('./audio/useAudioSession', () => ({ useAudioSession: () => ({
  startRecording: vi.fn(), stopRecording: vi.fn(), playAudioFromBase64: vi.fn(), clearPlayer: vi.fn(), waitForPlaybackCompletion: vi.fn(),
}) }));
vi.mock('./useAuth', () => ({ useAuth: () => ({ accessToken: 'test' }) }));
vi.mock('./useServices', () => ({ useServices: () => ({ realtimeService: {} }) }));
vi.mock('./useSettings', () => ({ useSettings: () => ({ settings: {
  streamingEnabled: true, showIntermediateMessages: true, showReasoningText: true, showToolInvocations: transport.showTools,
} }) }));

function Transcript() {
  useVoiceChat({ backendUrl: 'ws://test/realtime', initialPlatform: 'google', isActive: false, conversationId: 'conversation' });
  const { messages } = useMessages();
  return <output data-testid="timeline">{JSON.stringify(messages.get('conversation') ?? [])}</output>;
}

it.each(['generate_image', 'edit_image'])('retains %s and required approvals through voice streaming and persistence with details hidden', functionName => {
  cleanup();
  transport.showTools = false;
  render(<MessagesProvider><Transcript /></MessagesProvider>);
  const source = { sessionId: 'session', turnId: 'turn', entryId: 'assistant', entryRole: 'assistant', role: 'assistant',
    entryIndex: 1, timelineItemId: 'item-assistant', contentItemId: 'image-tool' };
  const content = [
    { type: 'tool_invocation', contentItemId: 'image-tool', toolInvocationId: 'image-tool', functionName, status: 'completed',
      displayResult: { images: [{ mediaId: 'saved-image' }] } },
    { type: 'tool_invocation', contentItemId: 'approval', toolInvocationId: 'approval', functionName: 'write', pendingApproval: { approvalRequestId: 'approval' } },
    { type: 'tool_invocation', contentItemId: 'hidden', toolInvocationId: 'hidden', functionName: 'lookup', status: 'completed' },
  ];
  const send = (event: object) => transport.props.onTextMessage(JSON.stringify(event));
  const rows = () => JSON.parse(screen.getByTestId('timeline').textContent!);
  act(() => {
    send({ type: 'conversation.entry.created', ...source });
    for (const contentItem of content) send({ type: 'conversation.entry.content_item.updated', ...source, contentItem });
  });
  expect(rows()).toHaveLength(1);
  expect(rows()[0].content.map((item: any) => item.toolInvocationId)).toEqual(['image-tool', 'approval']);
  const message = { id: 'saved', role: 'assistant', conversationId: 'conversation', sequence: 1, content, realtime: { source } };
  for (const type of ['conversation.entry.completed', 'conversation.message.persisted']) {
    act(() => send({ type, ...source, entryStatus: 'completed', message }));
    expect(rows()).toHaveLength(1);
    expect(rows()[0].content.map((item: any) => item.toolInvocationId)).toEqual(['image-tool', 'approval']);
  }
  transport.showTools = true;
  cleanup();
});

it('renders two real message rows, corrects hypotheses, and retains durable identities on call close', () => {
  render(<MessagesProvider><Transcript /></MessagesProvider>);
  const source = (role: string) => ({ sessionId: 'google-session', turnId: 'turn', entryId: role,
    entryRole: role, role, entryIndex: role === 'user' ? 0 : 1, timelineItemId: `item-${role}`, contentItemId: `content-${role}` });
  const send = (event: object) => transport.props.onTextMessage(JSON.stringify(event));
  const rows = () => JSON.parse(screen.getByTestId('timeline').textContent!);
  act(() => {
    for (const role of ['user', 'assistant']) send({ type: 'conversation.entry.created', ...source(role) });
    send({ type: 'conversation.entry.delta', ...source('user'), delta: 'Hello world' });
    send({ type: 'conversation.entry.content_item.updated', ...source('user'), contentItem: { type: 'text', text: 'Hello Google', contentItemId: 'content-user' } });
    send({ type: 'conversation.entry.delta', ...source('assistant'), delta: 'Hi' });
    send({ type: 'conversation.entry.delta', ...source('assistant'), delta: ' there' });
    send({ type: 'response.output_audio_transcript.delta', delta: 'Hi there' });
  });
  expect(rows()).toHaveLength(2);
  expect(rows().map((row: any) => row.content[0].text)).toEqual(['Hello Google', 'Hi there']);
  act(() => {
    for (const [role, text, sequence] of [['user', 'Hello Google', 1], ['assistant', 'Hi there', 2]] as const) {
      const message = { id: `saved-${role}`, role, sequence, conversationId: 'conversation',
        content: [{ type: 'text', text, contentItemId: `content-${role}` }], realtime: { source: source(role) } };
      for (const type of ['conversation.entry.completed', 'conversation.message.persisted']) {
        send({ type, ...source(role), entryStatus: role === 'assistant' ? 'interrupted' : 'completed', message });
      }
    }
    transport.props.onClose('End Call');
  });
  expect(rows()).toHaveLength(2);
  expect(rows().map((row: any) => row.id)).toEqual(['saved-user', 'saved-assistant']);
  expect(rows().map((row: any) => row.sequence)).toEqual([1, 2]);
  expect(rows()[1]).toMatchObject({ isIncomplete: true, isStreaming: false });
});

it('settles Google message actions and recorded media before response.done or playback drain', () => {
  cleanup();
  render(<MessagesProvider><Transcript /></MessagesProvider>);
  const source = { sessionId: 'google-session', turnId: 'turn', entryId: 'assistant', entryRole: 'assistant',
    role: 'assistant', entryIndex: 1, timelineItemId: 'item-assistant', contentItemId: 'text-assistant' };
  const send = (event: object) => transport.props.onTextMessage(JSON.stringify(event));
  const rows = () => JSON.parse(screen.getByTestId('timeline').textContent!);
  act(() => {
    send({ type: 'conversation.entry.created', ...source });
    send({ type: 'conversation.entry.delta', ...source, delta: 'Hello' });
    send({ type: 'response.output_audio.delta', delta: 'AQIDBA==' });
  });
  expect(rows()[0].isStreaming).toBe(true);
  const message = { id: 'saved-audio', role: 'assistant', conversationId: 'conversation', sequence: 2,
    content: [{ type: 'text', text: 'Hello', contentItemId: 'text-assistant' },
      { type: 'audio', mediaId: 'recording', contentItemId: 'audio-assistant', url: '/signed-recording.wav' }], realtime: { source } };
  act(() => {
    for (const type of ['conversation.entry.completed', 'conversation.message.persisted']) {
      send({ type, ...source, entryStatus: 'completed', message });
    }
  });
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toMatchObject({ id: 'saved-audio', isStreaming: false });
  expect(rows()[0].isIncomplete).toBeFalsy();
  expect(rows()[0].content).toEqual(message.content);
  act(() => send({ type: 'response.done' }));
  expect(rows()).toHaveLength(1);
  expect(rows()[0].content).toEqual(message.content);
});
