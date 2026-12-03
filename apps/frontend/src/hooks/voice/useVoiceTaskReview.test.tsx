import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useVoiceTaskReview } from './useVoiceTaskReview';
import { MessagesProvider } from '../../contexts/MessagesProvider';
import { useMessages } from '../useMessages';
import MessageList from '../../components/Chat/Messages/MessageList';
import type { ChatMessage } from '../../types';
import { voiceTaskPresentation } from '../../services/voice/VoiceTaskPresentation';

vi.mock('../../components/Chat/Messages/Message', () => ({ default: ({ message, collapseContent }: { message: ChatMessage; collapseContent?: boolean }) => {
  const content = <span>{message.content.map(item => item.type === 'text' ? item.text : item.type).join(' ')}</span>;
  return collapseContent ? <details><summary>Task details</summary>{content}</details> : content;
} }));

const service = vi.hoisted(() => ({ recoverRun: vi.fn() }));
vi.mock('../useServices', () => ({ useServices: () => ({ runChatService: service }) }));
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const state = (status = 'running', pending = true) => ({ run: { id: 'run', conversationId: 'conversation', status },
  snapshot: { runId: 'run', conversationId: 'conversation', latestSequence: 1,
    pendingApproval: pending ? { approvalRequestId: 'approval', status: 'pending' } : undefined } });

it('reconciles paused approvals every 30 seconds and immediately on pushed decisions or returning', async () => {
  vi.useFakeTimers(); service.recoverRun.mockReset().mockResolvedValue(state());
  const view = renderHook(() => useVoiceTaskReview('run', 'conversation'), { wrapper: MessagesProvider });
  await act(async () => {});
  await act(async () => vi.advanceTimersByTimeAsync(29_999));
  expect(service.recoverRun).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(service.recoverRun).toHaveBeenCalledTimes(2);
  await act(async () => window.dispatchEvent(new CustomEvent('gaia:voice-task-updated', { detail: { runId: 'other' } })));
  expect(service.recoverRun).toHaveBeenCalledTimes(2);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(service.recoverRun).toHaveBeenCalledTimes(3);
  service.recoverRun.mockResolvedValue(state('completed', false));
  await act(async () => window.dispatchEvent(new CustomEvent('gaia:voice-task-updated', { detail: { runId: 'run' } })));
  expect(view.result.current?.state?.run.status).toBe('completed');
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(service.recoverRun).toHaveBeenCalledTimes(4);
  view.unmount();
});

it('preserves active progress polling and catches an event arriving during a snapshot without overlapping reads', async () => {
  vi.useFakeTimers(); service.recoverRun.mockReset();
  let resolve!: (value: ReturnType<typeof state>) => void;
  service.recoverRun.mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockResolvedValue(state('running', false));
  const view = renderHook(() => useVoiceTaskReview('run', 'conversation'), { wrapper: MessagesProvider });
  act(() => window.dispatchEvent(new CustomEvent('gaia:voice-task-updated', { detail: { runId: 'run' } })));
  expect(service.recoverRun).toHaveBeenCalledTimes(1);
  await act(async () => resolve(state()));
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(service.recoverRun).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(service.recoverRun).toHaveBeenCalledTimes(3);
  view.unmount();
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(service.recoverRun).toHaveBeenCalledTimes(3);
});

it('adds completed task details during the call, deduplicates refreshes and retains them after closing call controls', async () => {
  service.recoverRun.mockReset().mockResolvedValue(state('running', false));
  function Task() { useVoiceTaskReview('run', 'conversation'); return null; }
  function Transcript({ call }: { call: boolean }) {
    const { messages } = useMessages();
    return <>{call && <Task />}<MessageList messages={messages.get('conversation') ?? []} /></>;
  }
  const view = render(<MessagesProvider><Transcript call /></MessagesProvider>);
  await act(async () => {});
  expect(screen.queryByText('Task details')).toBeNull();
  service.recoverRun.mockResolvedValue({ ...state('completed', false), result: { runId: 'run', status: 'completed',
    message: { id: 'result', sequence: 4, conversationId: 'conversation', role: 'assistant',
      voice: { sessionId: 'call', kind: 'task_result' },
      content: [{ type: 'tool_invocation', toolInvocationId: 'tool' }, { type: 'text', text: 'Weather lookup result' }] } } });
  const update = () => window.dispatchEvent(new CustomEvent('gaia:voice-task-updated', { detail: { runId: 'run' } }));
  await act(async () => update());
  const details = screen.getByText('Task details').closest('details');
  expect(details).not.toHaveAttribute('open');
  fireEvent.click(screen.getByText('Task details'));
  expect(screen.getByText('tool_invocation Weather lookup result')).toBeVisible();
  // A dialog temporarily owns the same result, then gives it back on close.
  let release!: () => void;
  act(() => { release = voiceTaskPresentation.present({}, 'result'); });
  expect(screen.queryByText('Task details')).toBeNull();
  act(() => release());
  await act(async () => { update(); window.dispatchEvent(new Event('focus')); });
  expect(screen.getAllByText('Task details')).toHaveLength(1);
  view.rerender(<MessagesProvider><Transcript call={false} /></MessagesProvider>);
  expect(screen.getAllByText('Task details')).toHaveLength(1);
  view.unmount();
});

it.each(['completed', 'cancelled', 'failed'])('merges a %s result by saved identity and sequence without replacing captions or other conversations', async status => {
  service.recoverRun.mockReset().mockResolvedValue(state('running', false));
  const view = renderHook(() => { useVoiceTaskReview('run', 'conversation'); return useMessages(); }, { wrapper: MessagesProvider });
  const caption: ChatMessage = { id: 'caption', sequence: 5, role: 'assistant',
    voice: { sessionId: 'call', kind: 'spoken' }, content: [{ type: 'text', text: 'Spoken summary' }] };
  const saved: ChatMessage = { id: 'result', sequence: 4, role: 'assistant',
    voice: { sessionId: 'call', kind: 'task_result' }, content: [{ type: 'text', text: 'Saved task result' }] };
  act(() => view.result.current.setMessages(new Map([['conversation', [caption]], ['other', [saved]]])));
  await act(async () => {});
  service.recoverRun.mockResolvedValue({ ...state(status, false), result: { message: saved } });
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(view.result.current.messages.get('conversation')?.map(message => message.id)).toEqual(['result', 'caption']);
  expect(view.result.current.messages.get('conversation')?.[1]).toEqual(caption);
  expect(view.result.current.messages.get('other')).toEqual([saved]);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(view.result.current.messages.get('conversation')).toHaveLength(2);
  view.unmount();
});

it('ignores an obsolete task read after switching conversations', async () => {
  let resolve!: (value: unknown) => void;
  service.recoverRun.mockReset().mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const view = renderHook(({ run, conversation }) => { useVoiceTaskReview(run, conversation); return useMessages(); },
    { wrapper: MessagesProvider, initialProps: { run: 'run', conversation: 'conversation' } });
  service.recoverRun.mockResolvedValue({ run: { id: 'new', conversationId: 'other', status: 'running' },
    snapshot: { runId: 'new', conversationId: 'other', latestSequence: 1 } });
  view.rerender({ run: 'new', conversation: 'other' });
  await act(async () => resolve({ ...state('completed', false), result: { message: { id: 'old-result',
    voice: { sessionId: 'old-call', kind: 'task_result' }, content: [{ type: 'text', text: 'Old result' }] } } }));
  expect(view.result.current.messages.size).toBe(0);
  view.unmount();
});

it.each([false, true])('places a saved calculator result before its readback when persistence arrives late=%s', async late => {
  service.recoverRun.mockReset().mockResolvedValue(state('running', false));
  const view = renderHook(() => {
    useVoiceTaskReview('run', 'conversation');
    return useMessages();
  }, { wrapper: MessagesProvider });
  const spoken: ChatMessage['voice'] = { sessionId: 'call', kind: 'spoken' };
  const acknowledgement: ChatMessage = { id: 'thanks', sequence: 8, role: 'assistant', voice: spoken,
    content: [{ type: 'text', text: 'Thanks' }] };
  const readback: ChatMessage = { id: 'spoken', role: 'assistant', voice: spoken,
    content: [{ type: 'text', text: 'The result is 391.' }] };
  const saved: ChatMessage = { id: 'result', sequence: 9, role: 'assistant',
    voice: { sessionId: 'call', kind: 'task_result' }, content: [{ type: 'text', text: '17 times 23 = 391' }] };
  act(() => view.result.current.setMessages(new Map([['conversation', [acknowledgement, readback]]])));
  await act(async () => {});

  const persistReadback = () => act(() => view.result.current.registerRealtimeMessageItem('conversation', 'assistant', {
    sessionId: 'call', entryId: 'readback-entry', messageId: 'spoken', voice: spoken, sequence: 10,
  }));
  if (!late) persistReadback();
  service.recoverRun.mockResolvedValue({ ...state('completed', false), result: { message: saved } });
  await act(async () => window.dispatchEvent(new Event('focus')));
  if (late) persistReadback();

  expect(view.result.current.messages.get('conversation')?.map(row => row.id)).toEqual(['thanks', 'result', 'spoken']);
  expect(view.result.current.messages.get('conversation')?.[2]).toMatchObject({ sequence: 10, content: readback.content });
  view.unmount();
});
