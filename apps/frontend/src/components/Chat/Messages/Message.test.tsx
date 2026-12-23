import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InspectConversation } from '../Runs/ConversationInspectionHost';
import Message, { type MessageContentAnnotation } from './Message';
import type { ChatMessage } from '../../../types';
import { voiceCallCoordinator } from '../../../services/voice/VoiceCallCoordinator';
import { toast } from 'react-toastify';
import { config } from '../../../config/config';

const mediaGetMedia = vi.hoisted(() => vi.fn());
const googleDownload = vi.hoisted(() => vi.fn());
const microsoftDownload = vi.hoisted(() => vi.fn());
const synthesize = vi.hoisted(() => vi.fn());
const entryReplay = vi.hoisted(() => vi.fn());
const audioStarted = vi.hoisted(() => vi.fn());
const audioEnded = vi.hoisted(() => vi.fn());
const voice = vi.hoisted(() => ({ current: { name: 'alloy', platform: 'openai' } as { name: string; platform: string } | undefined }));

vi.mock('../../../hooks/audio/useAudio', () => ({
  useAudio: () => ({
    volume: 1,
    handleAudioPlay: audioStarted,
    handleAudioEnd: audioEnded,
  }),
}));

vi.mock('../../../hooks/useServices', () => ({
  useServices: () => ({
    realtimeService: { getEntryReplay: entryReplay },
    speechService: {
      synthesize,
    },
    mediaService: {
      getMedia: mediaGetMedia,
    },
    integrationsService: { downloadGoogleFile: googleDownload, downloadMicrosoftFile: microsoftDownload },
  }),
}));

vi.mock('../../../hooks/useVoices', () => ({
  default: () => ({
    currentVoice: voice.current,
  }),
}));

vi.mock('../../../hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'light' }),
}));

vi.mock('./CodeBlock', () => ({
  default: () => null,
}));

describe('Message', () => {
  it('allows inspection of a streamed reply before the saved conversation ID arrives', async () => {
    const inspect = vi.fn();
    const message: ChatMessage = { role: 'assistant', content: [{ type: 'text', text: 'Answer' }] };

    render(
      <InspectConversation.Provider value={inspect}>
        <Message message={message} inspectionRunId="new-run" inspectionConversationId="active-chat" />
      </InspectConversation.Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Inspect conversation' }));
    expect(inspect).toHaveBeenCalledWith('active-chat');
  });

  it.each(['google', 'microsoft'] as const)('keeps one authenticated %s receipt action alive when prose becomes Markdown', async provider => {
    const id = 'c'.repeat(32);
    const path = `/integrations/${provider}/downloads/${id}`;
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:integration');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const download = provider === 'google' ? googleDownload : microsoftDownload;
    let finish: (value: Response) => void = () => {};
    download.mockImplementation(() => new Promise<Response>(resolve => { finish = resolve; }));
    const view = render(<Message message={{ role: 'assistant', content: [{ type: 'text', text: `File ready: \`${path}\`` }] }} />);

    expect(download).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: `Download ${provider === 'google' ? 'Google' : 'Microsoft'} file` }));
    const signal = download.mock.calls[0][1] as AbortSignal;
    view.rerender(<Message message={{ role: 'assistant', content: [{ type: 'text', text: `[Save fixture](${path}) ${path}` }] }} />);

    expect(signal.aborted).toBe(false);
    expect(screen.getByRole('button', { name: 'Save fixture' })).toBeDisabled();
    expect(screen.getAllByRole('button', { name: /Save fixture/ })).toHaveLength(1);

    await act(async () => { finish(new Response('fixture')); });

    expect(create).toHaveBeenCalledOnce();
    expect(download).toHaveBeenCalledOnce();
  });

  it('routes only canonical Google markdown downloads through authentication and leaves external links ordinary', async () => {
    const id = 'a'.repeat(32);
    const path = `/integrations/google/downloads/${id}`;
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:google');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    googleDownload.mockResolvedValue(new Response('report', { headers: { 'Content-Disposition': "attachment; filename*=UTF-8''report.txt" } }));
    render(<Message message={{
      role: 'assistant',
      content: [{
        type: 'text',
        text:
          `[Download report](${path}) [External](https://example.com${path}) [Query](${path}?token=untrusted) [Ordinary](https://example.com/report.txt)`
      }]
    }} />);

    expect(screen.getByRole('link', { name: 'External' })).toHaveAttribute('href', `https://example.com${path}`);
    expect(screen.getByRole('link', { name: 'Query' })).toHaveAttribute('href', `${path}?token=untrusted`);
    expect(screen.getByRole('link', { name: 'Ordinary' })).toHaveAttribute('href', 'https://example.com/report.txt');
    expect(googleDownload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Download report' }));

    await waitFor(() => expect(create).toHaveBeenCalledOnce());

    expect(googleDownload).toHaveBeenCalledWith(id, expect.any(AbortSignal));
    expect(mediaGetMedia).not.toHaveBeenCalled();
  });

  it.each([
    ['google', 'relative'], ['google', 'absolute'], ['microsoft', 'relative'], ['microsoft', 'absolute'],
  ] as const)('routes a canonical %s %s download through its provider while leaving foreign links unchanged', async (
    provider,
    form
  ) => {
    const id = 'b'.repeat(32);
    const path = `/integrations/${provider}/downloads/${id}`;
    const href = form === 'relative' ? path : `${config.apiBaseUrl}${config.apiBasePath}${path}`;
    const foreign = `https://foreign.example/api/v1${path}`;
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:integration');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const download = provider === 'google' ? googleDownload : microsoftDownload;
    download.mockResolvedValue(new Response(new Uint8Array([0, 255, 13, 10])));
    render(<Message message={{
      role: 'assistant', content: [{
        type: 'text', text:
          `[Download fixture](${href}) [Foreign](${foreign}) [Untrusted query](${href}?token=untrusted)`
      }]
    }} />);

    expect(screen.getByRole('link', { name: 'Foreign' })).toHaveAttribute('href', foreign);
    expect(screen.getByRole('link', { name: 'Untrusted query' })).toHaveAttribute('href', `${href}?token=untrusted`);
    expect(googleDownload).not.toHaveBeenCalled();
    expect(microsoftDownload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Download fixture' }));

    await waitFor(() => expect(create).toHaveBeenCalledOnce());

    expect(download).toHaveBeenCalledWith(id, expect.any(AbortSignal));
    expect(provider === 'google' ? microsoftDownload : googleDownload).not.toHaveBeenCalled();
    expect(mediaGetMedia).not.toHaveBeenCalled();
  });

  it.each(['google', 'microsoft'] as const)('keeps a pending %s download alive through Copy and message content updates', async provider => {
    const id = 'a'.repeat(32);
    const text = `[Download report](/integrations/${provider}/downloads/${id})`;
    const message: ChatMessage = { role: 'assistant', content: [{ type: 'text', text }] };
    const copy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: copy } });
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:google');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    let finish: (value: Response) => void = () => {};
    const download = provider === 'google' ? googleDownload : microsoftDownload;
    download.mockImplementation(() => new Promise<Response>(resolve => { finish = resolve; }));

    try {
      const view = render(<Message message={message} />);
      fireEvent.click(screen.getByRole('button', { name: 'Download report' }));
      const signal = download.mock.calls[0][1] as AbortSignal;
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

      expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible();

      expect(signal.aborted).toBe(false);

      view.rerender(<Message message={{ ...message, content: [{ type: 'text', text: `${text} Updated answer` }] }} />);

      expect(signal.aborted).toBe(false);
      expect(screen.getByRole('button', { name: 'Download report' })).toBeDisabled();
      expect(screen.getByRole('status')).toHaveTextContent('Downloading');

      await act(async () => { finish(new Response('report')); });

      expect(create).toHaveBeenCalledOnce();
      expect(download).toHaveBeenCalledOnce();
      expect(screen.getByRole('button', { name: 'Download report' })).toBeEnabled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows sources for a message whose only content is hidden technical detail', async () => {
    render(<Message showToolInvocations={false} message={{ id: 'source-only', role: 'assistant',
      webSources: { version: 1, entries: [{ sourceRef: 'saved', toolInvocationId: 'lookup', url: 'https://example.com',
        title: 'Retrieved page', observedKind: 'search_result', observedAt: '2026-10-20T12:00:00Z', citedInAnswer: false }] },
      content: [{ type: 'tool_invocation', toolInvocationId: 'lookup', toolId: 'web', functionName: 'web_search', status: 'completed' }] }} />);

    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Read Aloud' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Sources · 1' }));

    expect(await screen.findByRole('link', { name: 'Retrieved page' })).toBeVisible();
  });

  it('offers saved sources independently of hidden technical tool details', async () => {
    const webSources = { version: 1 as const, entries: [{ sourceRef: 'source', toolInvocationId: 'lookup', url: 'https://example.com',
      title: 'Saved page', observedKind: 'search_result' as const, observedAt: '2026-10-20T12:00:00Z', citedInAnswer: true }] };
    const message: ChatMessage = { id: 'saved', role: 'assistant', webSources, content: [
      { type: 'text', text: 'Answer with a saved source' },
      { type: 'tool_invocation', toolInvocationId: 'lookup', toolId: 'web', functionName: 'search_web', status: 'completed' },
    ] };
    const view = render(<Message message={message} showToolInvocations={false} />);

    expect(view.container.querySelector('.tool-invocation-content')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sources · 1' }));

    expect(await screen.findByRole('link', { name: 'Saved page' })).toHaveAttribute('href', 'https://example.com/');
  });

  it('keeps source access for a saved incomplete answer without changing speech or copy eligibility', () => {
    render(<Message message={{ id: 'partial', role: 'assistant', isIncomplete: true,
      webSources: { version: 1, entries: [{ sourceRef: 'source', toolInvocationId: 'lookup', url: 'https://example.com',
        observedKind: 'search_result', observedAt: '2026-10-20T12:00:00Z', citedInAnswer: false }] },
      content: [{ type: 'text', text: 'Partial answer' }] }} />);

    expect(screen.getByRole('button', { name: 'Sources · 1' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Read Aloud' })).toBeNull();
  });

  it('keeps task progress inline in chronological order with tools and the final answer after streaming completes', () => {
    const content: ChatMessage['content'] = [
      { type: 'intermediate_text', contentItemId: 'subagent_update_milestone', text: 'The worker narrowed the issue to the schema.' },
      { type: 'tool_invocation', toolInvocationId: 'verify-schema', toolId: 'schema', functionName: 'verify_schema', status: 'completed' },
      { type: 'intermediate_text', contentItemId: 'subagent_update_verification', text: 'The worker verified the schema fix.' },
      { type: 'text', contentItemId: 'final-answer', text: 'The final fix is verified.' },
    ];
    const view = render(<Message message={{ role: 'assistant', isStreaming: true, content }} />);

    expect(screen.getByText('The worker narrowed the issue to the schema.')).toBeVisible();
    view.rerender(<Message message={{ role: 'assistant', isStreaming: false, content }} />);

    expect(screen.getByText('The final fix is verified.')).toBeVisible();
    expect(screen.getByText('The worker narrowed the issue to the schema.')).toBeVisible();
    expect(screen.getByText('The worker verified the schema fix.')).toBeVisible();
    expect(screen.getByText('The worker narrowed the issue to the schema.').closest('.intermediate-content')).not.toBeNull();
    expect(view.container.querySelectorAll('.message.assistant > .message-content-item, .message.assistant > .tool-invocation-block'))
      .toHaveLength(4);
    expect(Array.from(view.container.querySelector('.message.assistant')!.children).slice(0, 4).map(item => item.className))
      .toEqual([
        'message-content-item message-content-item--intermediate_text intermediate-content',
        'tool-invocation-block',
        'message-content-item message-content-item--intermediate_text intermediate-content',
        'message-content-item message-content-item--text markdown',
      ]);
    expect(screen.queryByText(/Progress updates/)).not.toBeInTheDocument();
    expect(screen.getAllByText('The worker narrowed the issue to the schema.')).toHaveLength(1);
  });

  it('renders content annotations in place without moving canonical text or tool calls', () => {
    const tool: ChatMessage['content'][number] = { type: 'tool_invocation', toolInvocationId: 'report', toolId: 'subagents', functionName: 'subagent_report', status: 'completed' };
    const answer: ChatMessage['content'][number] = { type: 'text', text: 'Final answer after reporting' };
    const content: ChatMessage['content'] = [{ type: 'intermediate_text', text: 'Inspecting credentials' }, tool, answer];
    const { container } = render(<Message message={{ role: 'assistant', content }} contentAnnotations={new Map<ChatMessage['content'][number], MessageContentAnnotation>([
      [tool, { after: <p>Reported finding</p> }], [answer, { before: <small>Completed · 6s</small> }],
    ])} />);
    const text = container.textContent!;
    const sequence = ['Inspecting credentials', 'subagent_report', 'Reported finding', 'Completed · 6s', 'Final answer after reporting'];

    for (let index = 1; index < sequence.length; index++) expect(text.indexOf(sequence[index - 1])).toBeLessThan(text.indexOf(sequence[index]));

    expect(screen.getByText('Final answer after reporting')).toBeVisible();
    expect(content[1]).toBe(tool);
  });

  it('keeps saved voice task progress and its result visible while reasoning still uses its expander', () => {
    render(<Message collapseContent message={{ role: 'assistant', voice: { sessionId: 'call', kind: 'task_result' },
      content: [
        { type: 'intermediate_text', contentItemId: 'subagent_update_saved', text: 'The worker finished checking the files.' },
        { type: 'tool_invocation', toolInvocationId: 'voice-verify', toolId: 'files', functionName: 'verify_files', status: 'completed', displayArguments: { path: '/workspace' } },
        { type: 'reasoning_text', contentItemId: 'reasoning', text: 'Private reasoning about the files.' },
        { type: 'text', text: 'The files are verified.' },
      ] }} activity={<button>Subagents · 1 completed</button>} />);

    expect(screen.getByText('The worker finished checking the files.')).toBeVisible();
    expect(screen.getByText('The files are verified.')).toBeVisible();
    expect(screen.queryByText('Task details')).not.toBeInTheDocument();
    expect(screen.queryByText(/Progress updates/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /show reasoning/i })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: 'Show tool details' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Private reasoning about the files.')).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'Subagents · 1 completed' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible();
  });

  it('keeps the Desk review visible on saved voice tasks with diagnostics hidden', () => {
    const reviewId = 'f9c698a1-8272-4c3f-bbdb-2d73d13293e3';
    render(<Message collapseContent showToolInvocations={false} message={{
      role: 'assistant', voice: { sessionId: 'call', kind: 'task_result' },
      content: [{
        type: 'tool_invocation', toolInvocationId: 'prepare', toolId: 'integrations',
        functionName: 'prepare_desk_mail', status: 'completed',
        displayResult: { value: { status: 'pending', deskReviewId: reviewId, deskRevision: 1 }, redactions: [], collapsed: [] },
      }],
    }} />);
    expect(screen.getByRole('link', { name: 'Review in Desk' })).toBeVisible();
    expect(screen.queryByText('Task details')).toBeNull();
    expect(screen.queryByText('prepare_desk_mail')).toBeNull();
  });

  it('keeps task activity with its answer before the message actions', () => {
    render(<Message message={{ role: 'assistant', content: [{ type: 'text', text: 'Completed answer' }] }}
      activity={<button>Subagents · 2 completed</button>} />);

    const answer = screen.getByText('Completed answer');
    const activity = screen.getByRole('button', { name: 'Subagents · 2 completed' });
    const copy = screen.getByRole('button', { name: 'Copy' });

    expect(answer.closest('.message')).toContainElement(activity);
    expect(answer.compareDocumentPosition(activity) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(activity.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('hides task actions until expanded while conversation activity and spoken replay stay accessible', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    render(<>
      <Message message={{
        role: 'assistant', voice: { sessionId: 'call', kind: 'spoken' },
        realtime: { source: { sessionId: 'call', entryId: 'caption' } }, content: [],
      }} />
      <Message collapseContent message={{
        role: 'assistant', voice: { sessionId: 'call', kind: 'task_result' },
        content: [{ type: 'text', text: 'Saved backend result' }],
      }} activity={<button>Subagents · 2 completed</button>} />
    </>);

    const result = screen.getByText('Saved backend result');
    const summary = screen.getByText('Task details');
    const replay = screen.getByRole('button', { name: 'Play original call audio' });
    const launcher = screen.getByRole('button', { name: 'Subagents · 2 completed' });
    expect(result).not.toBeVisible();
    expect(launcher).toBeVisible();
    expect(replay).toHaveAccessibleDescription('No transcript is available for this message.');
    const taskCopy = within(summary.parentElement!).getByLabelText('Copy');
    expect(taskCopy).not.toBeVisible();
    expect(replay.closest('details')).toBeNull();
    fireEvent.click(summary);

    expect(result).toBeVisible();
    expect(taskCopy).toBeVisible();
    expect(replay).toHaveAccessibleDescription('No transcript is available for this message.');
    fireEvent.click(summary);
    expect(taskCopy).not.toBeVisible();
    expect(launcher).toBeVisible();
    expect(replay).toBeVisible();
  });

  it('keeps Copy but never offers synthesized speech for a Live backend task result', async () => {
    const copy = vi.fn().mockResolvedValue(undefined);

    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: copy } });

    try {
      render(<Message message={{
        id: 'task-result', role: 'assistant',
        voice: { sessionId: 'call', taskId: 'task', kind: 'task_result' },
        content: [{ type: 'text', text: 'Verified backend result' }]
      }} />);

      expect(screen.queryByRole('button', { name: /read aloud|play.*audio|play.*recording/i })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

      expect(copy).toHaveBeenCalledWith('Verified backend result');

      expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible();

      expect(synthesize).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it('shows a Copied checkmark for two seconds after copying', async () => {
    vi.useFakeTimers();
    const copy = vi.fn().mockResolvedValue(undefined);

    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: copy } });

    try {
      render(<Message message={{ id: 'copy-feedback', role: 'assistant', content: [{ type: 'text', text: 'Hello' }] }} />);
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));

      await act(async () => {});

      expect(copy).toHaveBeenCalledWith('Hello');
      expect(screen.getByRole('button', { name: 'Copied' })).toBeVisible();
      act(() => { vi.advanceTimersByTime(1999); });

      expect(screen.getByRole('button', { name: 'Copied' })).toBeVisible();
      act(() => { vi.advanceTimersByTime(1); });

      expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('does not mount an empty diagnostic wrapper with technical cards hidden', () => {
    const { container } = render(<Message showToolInvocations={false} message={{
      role: 'assistant', content: [
        { type: 'text', text: 'Visible answer' }, {
          type: 'tool_invocation', toolInvocationId: 'call', toolId: 'lookup',
          functionName: 'lookup', status: 'completed'
        },
      ]
    }} />);

    expect(screen.getByText('Visible answer')).toBeInTheDocument();
    expect(container.querySelector('.tool-invocation-content')).toBeNull();
    expect(screen.queryByText('lookup')).not.toBeInTheDocument();
  });

  it('keeps actions below revisable Live captions without waiting for turn completion or refresh', () => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const message: ChatMessage = {
      id: 'activity',
      role: 'assistant',
      isStreaming: true,
      voice: { sessionId: 'call', kind: 'spoken' },
      realtime: { source: { sessionId: 'call', entryId: 'entry' } },
      content: [{ type: 'text', text: 'Okay, cancel that.' }]
    };
    const view = render(<Message message={message} />);
    const row = view.container.querySelector('.voice-caption');

    expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Play original call audio' })).toBeVisible();
    expect(row?.querySelector('.message-content-item')?.nextElementSibling).toHaveClass('action-buttons');
    view.rerender(<Message message={{ ...message, content: [{ type: 'text', text: 'Okay, cancel that. Keep the draft.' }] }} />);

    expect(view.container.querySelector('.voice-caption')).toBe(row);
    expect(screen.getByText('Okay, cancel that. Keep the draft.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible();
    view.rerender(<Message message={{ ...message, isStreaming: false }} />);

    expect(screen.getByRole('button', { name: 'Play original call audio' })).toBeVisible();
    expect(screen.queryByText(/Caption updating/)).toBeNull();
  });
  const audioInstances: HTMLAudioElement[] = [];
  const recording = (): ChatMessage => ({
    id: 'voice-message', role: 'assistant', realtime: { source: { sessionId: 'voice-session' } },
    content: [{ type: 'text', text: 'Recorded answer' }, {
      type: 'audio', mediaId: 'recording-id', url: 'https://delivery.example/recording.wav',
      urlExpiresAt: '2099-01-01T00:00:00Z',
    }],
  });

  beforeEach(() => {
    googleDownload.mockReset();
    microsoftDownload.mockReset();
    entryReplay.mockReset();
    audioInstances.length = 0;
    synthesize.mockReset().mockResolvedValue(new Blob());
    audioStarted.mockReset();
    audioEnded.mockReset();
    voice.current = { name: 'alloy', platform: 'openai' };
    vi.stubGlobal('Audio', class {
      constructor(url: string) {
        const audio = document.createElement('audio');

        audio.src = url;
        audio.play = vi.fn().mockResolvedValue(undefined);
        audio.pause = vi.fn();
        audio.load = vi.fn();
        audioInstances.push(audio);

        return audio;
      }
    });
  });

  it.each(['caption', 'recording', 'text'] as const)('blocks %s playback with a transient notice without touching the live call', async (kind) => {
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const notice = vi.spyOn(toast, 'info').mockReturnValue('notice');
    const stopCall = vi.fn();
    const owner = {};
    voiceCallCoordinator.acquire(owner, stopCall);
    const input = { conversationId: 'active', sessionId: 'active-session', ready: true, sendText: vi.fn() };

    voiceCallCoordinator.setInput(owner, input);
    const message: ChatMessage = kind === 'recording' ? recording() : {
      id: 'message', role: 'assistant', content: [{ type: 'text', text: 'Answer' }],
      ...(kind === 'caption' ? {
        voice: { sessionId: 'saved', kind: 'spoken' as const },
        realtime: { source: { sessionId: 'saved', entryId: 'caption' } }
      } : {}),
    };

    try {
      const view = render(<Message message={message} />);
      const label = kind === 'caption' ? 'Play original call audio' : kind === 'recording' ? 'Play voice recording' : 'Read Aloud';

      fireEvent.click(screen.getByRole('button', { name: label }));

      expect(notice).toHaveBeenCalledWith(
        'End the active voice call before playing message audio.',
        { toastId: 'voice-playback-active-call', autoClose: 4000 }
      );
      expect(view.queryByText(/End the active voice call/)).toBeNull();
      expect(entryReplay).not.toHaveBeenCalled();
      expect(synthesize).not.toHaveBeenCalled();
      expect(audioInstances).toHaveLength(0);
      expect(stopCall).not.toHaveBeenCalled();
      expect(voiceCallCoordinator.getInput()).toBe(input);
      view.unmount();
    } finally { voiceCallCoordinator.release(owner); }
  });

  it('cancels pending TTS when a call starts without resuming it after the source arrives', async () => {
    let resolve!: (blob: Blob) => void;

    synthesize.mockReturnValueOnce(new Promise<Blob>(done => { resolve = done; }));
    const view = render(<Message message={{ id: 'text', role: 'assistant', content: [{ type: 'text', text: 'Answer' }] }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Read Aloud' }));
    const owner = {};
    const stopCall = vi.fn();
    act(() => voiceCallCoordinator.acquire(owner, stopCall));

    try {
      await act(async () => resolve(new Blob()));

      expect(audioInstances).toHaveLength(0);
      expect(stopCall).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Read Aloud' })).toHaveAttribute('aria-pressed', 'false');
      view.unmount();
    } finally { voiceCallCoordinator.release(owner); }
  });

  it('does not substitute the entire call or TTS for a missing message clip', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    entryReplay.mockResolvedValue({
      sessionId: 'live',
      entryId: 'caption',
      scope: 'session',
      recordings: [
        {
          id: 'segment',
          mediaId: 'media',
          status: 'available',
          epoch: 1,
          index: 0,
          media: { url: 'https://storage.test/original.wav' }
        },
      ]
    });
    const message: ChatMessage = {
      id: 'caption-message',
      role: 'assistant',
      voice: { sessionId: 'live', kind: 'spoken' },
      realtime: { source: { sessionId: 'live', entryId: 'caption' } },
      content: [{ type: 'text', text: 'Okay, cancel that.' }]
    };
    render(<Message message={message} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play original call audio' }));

    await waitFor(() => expect(screen.getByText(/No separate recording is available.*Call recordings & export.*GAIA audio/)).toBeVisible());

    expect(screen.getByLabelText('Original call audio')).not.toHaveAttribute('src');
    expect(play).not.toHaveBeenCalled();
    expect(screen.getByText('Okay, cancel that.')).toBeVisible();
    expect(screen.getByLabelText('Original call audio')).not.toHaveAttribute('crossorigin');
    expect(synthesize).not.toHaveBeenCalled();
    entryReplay.mockResolvedValue({ sessionId: 'live', entryId: 'caption', scope: 'session', recordings: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Play original call audio' }));

    await waitFor(() => expect(entryReplay).toHaveBeenCalledTimes(2));

    expect(play).not.toHaveBeenCalled();
    expect(synthesize).not.toHaveBeenCalled();
  });

  it('describes a saved recording without transcript text', () => {
    const message = recording();
    message.content = message.content.filter(item => item.type === 'audio');
    render(<Message message={message} />);
    expect(screen.getByRole('button', { name: 'Play voice recording' }))
      .toHaveAccessibleDescription('No transcript is available for this recording.');
  });

  it('keeps the transcript notice accurate when message recording is disabled', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    entryReplay.mockResolvedValue({ sessionId: 'live', entryId: 'entry', scope: 'message', status: 'disabled' });
    render(<Message message={{ role: 'assistant', voice: { sessionId: 'live', kind: 'spoken' },
      realtime: { source: { sessionId: 'live', entryId: 'entry' } }, content: [{ type: 'text', text: ' ' }] }} />);
    const replay = screen.getByRole('button', { name: 'Play original call audio' });
    fireEvent.click(replay);
    expect(await screen.findByText('Message recording is disabled.')).toBeVisible();
    expect(replay).toHaveAccessibleDescription('No transcript is available for this message.');
    expect(play).not.toHaveBeenCalled();
  });

  it('plays a saved entry without a transcript and associates later transcript text with its replay control', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    entryReplay.mockResolvedValue({ sessionId: 'live', entryId: 'entry', scope: 'message', status: 'available', media: { url: '/recording.wav' } });
    const message: ChatMessage = { id: 'recording', role: 'assistant', voice: { sessionId: 'live', kind: 'spoken' },
      realtime: { source: { sessionId: 'live', entryId: 'entry' } }, content: [] };
    const view = render(<Message message={message} />);
    const button = screen.getByRole('button', { name: 'Play original call audio' });
    expect(button).toHaveAccessibleDescription('No transcript is available for this message.');
    fireEvent.click(button);
    await waitFor(() => expect(play).toHaveBeenCalledOnce());
    view.rerender(<Message message={{ ...message, content: [{ type: 'text', text: 'First.' }, { type: 'text', text: 'Second.' }] }} />);
    expect(button).toHaveAccessibleDescription('First. Second.');
    expect(screen.getAllByText('First.')).toHaveLength(1);
    expect(screen.queryByText('No transcript is available for this message.')).toBeNull();
    expect(synthesize).not.toHaveBeenCalled();
  });

  it('keeps one cancellable play request while preparing and plays automatically without a visible player', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    entryReplay.mockResolvedValueOnce({ sessionId: 'live', entryId: 'caption', scope: 'message', status: 'preparing' })
      .mockResolvedValue({ sessionId: 'live', entryId: 'caption', scope: 'message', status: 'available', media: { url: '/message.wav' } });
    const message: ChatMessage = {
      id: 'caption-message',
      role: 'assistant',
      voice: { sessionId: 'live', kind: 'spoken' },
      realtime: { source: { sessionId: 'live', entryId: 'caption' } },
      content: [{ type: 'text', text: 'You got it.' }]
    };
    render(<Message message={message} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play original call audio' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Preparing message audio'));

    expect(screen.getByRole('status')).toHaveClass('visually-hidden');
    expect(screen.getByRole('button', { name: 'Cancel audio loading' })).toBeVisible();
    expect(play).not.toHaveBeenCalled();
    act(() => window.dispatchEvent(new CustomEvent('gaia:voice-clip-updated', { detail: { sessionId: 'live', entryId: 'caption' } })));

    await waitFor(() => expect(play).toHaveBeenCalledOnce());

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop playback' })).toBeVisible();
    expect(screen.getByLabelText('Original call audio')).not.toHaveAttribute('controls');
    expect(screen.getByLabelText('Original call audio')).not.toBeVisible();
    expect(synthesize).not.toHaveBeenCalled();
  });

  it.each(['boundary_unresolved', 'missing_audio'])('plays original audio without inferring missing words from %s coverage', async reason => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    entryReplay.mockResolvedValue({
      sessionId: 'live', entryId: 'caption', scope: 'message', status: 'partial', reason,
      media: { url: '/message.wav' }
    });
    render(<Message message={{
      id: 'caption-message',
      role: 'assistant',
      voice: { sessionId: 'live', kind: 'spoken' },
      realtime: { source: { sessionId: 'live', entryId: 'caption' } },
      content: [{ type: 'text', text: 'You got it.' }]
    }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play original call audio' }));

    await waitFor(() => expect(play).toHaveBeenCalledOnce());

    expect(screen.queryByText(/exact ending/)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByLabelText('Original call audio')).toHaveAttribute('src', '/message.wav');
    expect(synthesize).not.toHaveBeenCalled();
  });

  it('does not resurrect a cancelled preparing replay when its clip becomes ready', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();

    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    entryReplay.mockResolvedValue({ sessionId: 'live', entryId: 'caption', scope: 'message', status: 'preparing' });
    render(<Message message={{
      id: 'cancel-clip',
      role: 'assistant',
      voice: { sessionId: 'live', kind: 'spoken' },
      realtime: { source: { sessionId: 'live', entryId: 'caption' } },
      content: [{ type: 'text', text: 'You got it.' }]
    }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play original call audio' }));

    await waitFor(() => expect(screen.getByRole('status')).toBeVisible());

    fireEvent.click(screen.getByRole('button', { name: 'Cancel audio loading' }));
    entryReplay.mockResolvedValue({ sessionId: 'live', entryId: 'caption', scope: 'message', status: 'available', media: { url: '/message.wav' } });
    act(() => window.dispatchEvent(new CustomEvent('gaia:voice-clip-updated', { detail: { sessionId: 'live', entryId: 'caption' } })));

    await act(async () => {});

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: 'Play original call audio' })).toBeVisible();
    expect(play).not.toHaveBeenCalled();
  });

  it('shows recorded audio, replay and copy actions as soon as a Google generation is completed', () => {
    const content = [{ type: 'text', text: 'Hello' }, { type: 'audio', mediaId: 'google-recording', url: '/signed.wav' }];
    const realtime = { source: { sessionId: 'google-session' } };
    const { container, rerender } = render(<Message message={{ id: 'google-output', role: 'assistant', content, realtime, isStreaming: true } as any} />);

    expect(container.querySelector('.copy-button')).toBeNull();
    rerender(<Message message={{ id: 'google-output', role: 'assistant', content, realtime, isStreaming: false } as any} />);

    expect(container.querySelector('audio')).toBeNull();
    expect(container.querySelector('.read-aloud-button')).not.toBeNull();
    expect(container.querySelector('.copy-button')).not.toBeNull();
  });

  afterEach(() => {
    mediaGetMedia.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('plays the voice recording without a TTS voice and toggles Stop without overlapping audio', async () => {
    voice.current = undefined;
    const { container } = render(<Message message={recording()} />);

    expect(container.querySelector('audio')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Play voice recording' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop playback' })).toHaveAttribute('aria-pressed', 'true'));

    expect(audioInstances[0].src).toBe('https://delivery.example/recording.wav');
    expect(synthesize).not.toHaveBeenCalled();
    expect(audioStarted).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Stop playback' }));

    expect(audioInstances[0].pause).toHaveBeenCalledTimes(1);
    expect(audioInstances).toHaveLength(1);
    expect(audioEnded).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Play voice recording' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('does not report a playback failure when no TTS voice is configured', async () => {
    voice.current = undefined;
    render(<Message message={{ id: 'text', role: 'assistant', content: [{ type: 'text', text: 'Answer' }] }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Read Aloud' }));

    await act(async () => undefined);

    expect(synthesize).not.toHaveBeenCalled();
    expect(audioInstances).toHaveLength(0);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel audio loading' })).not.toBeInTheDocument();
  });

  it.each([false, true])('uses configured TTS when no voice recording exists (realtime=%s)', async (realtime) => {
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:tts');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const message = recording();

    message.content = [{ type: 'text', text: 'Normal answer' }];

    if (!realtime) message.realtime = undefined;

    render(<Message message={message} />);
    fireEvent.click(screen.getByRole('button', { name: 'Read Aloud' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop playback' })).toBeVisible());

    expect(synthesize).toHaveBeenCalledWith(
      'Normal answer',
      'alloy',
      'openai',
      undefined,
      undefined,
      expect.any(AbortSignal)
    );
    expect(createUrl).toHaveBeenCalledTimes(1);
    act(() => fireEvent.ended(audioInstances[0]));

    expect(revokeUrl).toHaveBeenCalledWith('blob:tts');
    expect(screen.getByRole('button', { name: 'Read Aloud' })).toBeVisible();
  });

  it('preserves ordinary audio attachments and uses TTS for their text', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:tts');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const message = recording();

    message.realtime = undefined;
    const { container } = render(<Message message={message} />);

    expect(container.querySelector('audio')).toHaveAttribute('controls');
    fireEvent.click(screen.getByRole('button', { name: 'Read Aloud' }));

    await waitFor(() => expect(synthesize).toHaveBeenCalledWith(
      'Recorded answer',
      'alloy',
      'openai',
      undefined,
      undefined,
      expect.any(AbortSignal)
    ));
  });

  it('renews an expired voice recording URL before playing without synthesizing replacement speech', async () => {
    mediaGetMedia.mockResolvedValueOnce({ signedUrl: 'https://delivery.example/renewed.wav' });
    const message = recording();
    message.content[1] = {
      type: 'audio',
      mediaId: 'recording-id',
      url: 'https://delivery.example/expired.wav',
      urlExpiresAt: '2020-01-01T00:00:00Z'
    };
    render(<Message message={message} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play voice recording' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop playback' })).toBeVisible());

    expect(audioInstances[0].src).toBe('https://delivery.example/renewed.wav');
    expect(mediaGetMedia).toHaveBeenCalledWith('recording-id');
    expect(synthesize).not.toHaveBeenCalled();
  });

  it('bounds failed recording recovery and reports an error instead of changing voices', async () => {
    mediaGetMedia.mockResolvedValueOnce({ signedUrl: 'https://delivery.example/replacement.wav' });
    render(<Message message={recording()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play voice recording' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop playback' })).toBeVisible());

    fireEvent.error(audioInstances[0]);

    await waitFor(() => expect(audioInstances[0].src).toBe('https://delivery.example/replacement.wav'));

    fireEvent.error(audioInstances[0]);

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Audio could not be played'));

    expect(mediaGetMedia).toHaveBeenCalledTimes(1);
    expect(synthesize).not.toHaveBeenCalled();
  });

  it('does not retry the same relative recording URL after the browser normalizes it', async () => {
    mediaGetMedia.mockResolvedValueOnce({ signedUrl: '/same-recording.wav' });
    const message = recording();

    message.content[1] = { type: 'audio', mediaId: 'recording-id', url: '/same-recording.wav', urlExpiresAt: '2099-01-01T00:00:00Z' };
    render(<Message message={message} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play voice recording' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop playback' })).toBeVisible());

    expect(audioInstances[0].src).not.toBe('/same-recording.wav');
    fireEvent.error(audioInstances[0]);

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Audio could not be played'));

    expect(audioInstances[0].play).toHaveBeenCalledTimes(1);
    expect(mediaGetMedia).toHaveBeenCalledTimes(1);
    expect(synthesize).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'unmount'])('cancels pending audio loading on %s so it cannot play later', async (action) => {
    let resolve!: (blob: Blob) => void;

    synthesize.mockReturnValueOnce(new Promise<Blob>(done => { resolve = done; }));
    const { unmount } = render(<Message message={{ id: 'text', role: 'assistant', content: [{ type: 'text', text: 'Answer' }] }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Read Aloud' }));

    if (action === 'cancel') fireEvent.click(screen.getByRole('button', { name: 'Cancel audio loading' }));
    else unmount();

    await act(async () => resolve(new Blob()));

    expect(audioInstances).toHaveLength(0);
  });

  it('stops replay when navigating away from the message', async () => {
    const { unmount } = render(<Message message={recording()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Play voice recording' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop playback' })).toBeVisible());

    unmount();

    expect(audioInstances[0].pause).toHaveBeenCalledTimes(1);
    expect(audioEnded).toHaveBeenCalledTimes(1);
  });

  it('renews an expired document URL by media ID before opening it', async () => {
    mediaGetMedia.mockResolvedValueOnce({ signedUrl: 'https://delivery.example/new-document' });
    const replace = vi.fn();
    const close = vi.fn();
    const pendingWindow = { opener: {}, location: { replace }, close } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(pendingWindow);

    render(
      <Message
        message={{
          id: 'assistant-document-message',
          role: 'assistant',
          isStreaming: false,
          content: [{
            type: 'document',
            mediaId: 'media-document-1',
            url: 'https://delivery.example/expired-document',
            urlExpiresAt: '2020-01-01T00:00:00.000Z',
          }],
        } as any}
      />,
    );

    fireEvent.click(screen.getByRole('link', { name: 'Download document' }));

    await waitFor(() => expect(mediaGetMedia).toHaveBeenCalledWith('media-document-1'));

    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(replace).toHaveBeenCalledWith('https://delivery.example/new-document');
    expect(close).not.toHaveBeenCalled();
  });

  it('resolves model-generated attachment links through the structured file item', () => {
    render(
      <Message
        message={{
          id: 'assistant-artifact-message',
          role: 'assistant',
          isStreaming: false,
          content: [
            {
              type: 'text',
              text: 'Download: [project.zip](attachment://58b8d061-50b9-49dd-a967-0e050a5cd8bc)',
            },
            {
              type: 'file',
              mediaId: '58b8d061-50b9-49dd-a967-0e050a5cd8bc',
              url: 'https://delivery.example/project.zip',
              urlExpiresAt: '2099-01-01T00:00:00.000Z',
              fileName: 'project.zip',
              mimeType: 'application/zip',
              fileSize: 1024,
            },
          ],
        } as any}
      />,
    );

    expect(screen.getByRole('link', { name: 'project.zip' })).toHaveAttribute(
      'href',
      'https://delivery.example/project.zip',
    );
    expect(screen.getByRole('link', { name: 'Download project.zip' })).toHaveAttribute(
      'href',
      'https://delivery.example/project.zip',
    );
  });

  it('stops a failed media refresh loop until one replacement delivery succeeds', async () => {
    mediaGetMedia
      .mockResolvedValueOnce({ signedUrl: 'https://delivery.example/audio-2' })
      .mockResolvedValueOnce({ signedUrl: 'https://delivery.example/audio-3' });

    const { container } = render(
      <Message
        message={{
          id: 'assistant-audio-message',
          role: 'assistant',
          isStreaming: false,
          content: [{
            type: 'audio',
            mediaId: 'media-audio-1',
            url: 'https://delivery.example/audio-1',
            urlExpiresAt: '2099-01-01T00:00:00.000Z',
          }],
        } as any}
      />,
    );

    const audio = container.querySelector('audio') as HTMLAudioElement;

    fireEvent.error(audio);

    await waitFor(() => expect(audio.src).toBe('https://delivery.example/audio-2'));

    fireEvent.error(audio);

    expect(mediaGetMedia).toHaveBeenCalledTimes(1);

    fireEvent.loadedMetadata(audio);
    fireEvent.error(audio);

    await waitFor(() => expect(audio.src).toBe('https://delivery.example/audio-3'));

    expect(mediaGetMedia).toHaveBeenCalledTimes(2);
  });

  it('allows a later media refresh after the delivery lookup fails', async () => {
    mediaGetMedia
      .mockRejectedValueOnce(new Error('delivery unavailable'))
      .mockResolvedValueOnce({ signedUrl: 'https://delivery.example/audio-recovered' });

    const { container } = render(
      <Message
        message={{
          id: 'assistant-audio-recovery-message',
          role: 'assistant',
          isStreaming: false,
          content: [{
            type: 'audio',
            mediaId: 'media-audio-recovery',
            url: 'https://delivery.example/audio-expired',
            urlExpiresAt: '2099-01-01T00:00:00.000Z',
          }],
        } as any}
      />,
    );

    const audio = container.querySelector('audio') as HTMLAudioElement;

    fireEvent.error(audio);

    await waitFor(() => expect(mediaGetMedia).toHaveBeenCalledTimes(1));

    fireEvent.error(audio);

    await waitFor(() => expect(audio.src).toBe('https://delivery.example/audio-recovered'));

    expect(mediaGetMedia).toHaveBeenCalledTimes(2);
  });

  it('shows assistant actions for completed messages even when reasoning text exists', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);

    Object.assign(navigator, {
      clipboard: {
        writeText,
      },
    });

    render(
      <Message
        message={{
          id: 'assistant-message-1',
          role: 'assistant',
          isStreaming: false,
          reasoningText: 'thinking',
          content: [{ type: 'text', text: 'done early' }],
        } as any}
      />,
    );

    expect(screen.getByRole('button', { name: /copy/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /copy/i }));

    expect(writeText).toHaveBeenCalledWith('done early');
  });

  it('does not show assistant actions when the completed message has no text content', () => {
    render(
      <Message
        message={{
          id: 'assistant-message-2',
          role: 'assistant',
          isStreaming: false,
          content: [{ type: 'reasoning_text', text: 'thinking only' }],
        } as any}
      />,
    );

    expect(screen.queryByRole('button', { name: /copy/i })).toBeNull();
  });

  it('renders intermediate content as ambient progress without final-message actions', () => {
    const { container } = render(
      <Message
        message={{
          id: 'assistant-message-3',
          role: 'assistant',
          isStreaming: false,
          content: [{ type: 'intermediate_text', text: 'Checking the latest files...' }],
        } as any}
      />,
    );

    expect(screen.getByText('Checking the latest files...')).toBeInTheDocument();
    expect(container.querySelector('.message.assistant .intermediate-content')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /copy/i })).toBeNull();
  });

  it('hides internal realtime approval decision tool invocations', () => {
    render(
      <Message
        message={{
          id: 'assistant-message-internal-tool',
          role: 'assistant',
          isStreaming: false,
          content: [
            {
              type: 'tool_invocation',
              toolInvocationId: 'approval-decision-tool-call',
              functionName: 'submit_tool_approval_decision',
              status: 'completed',
            },
            { type: 'text', text: 'The calculator result is 35.' },
          ],
        } as any}
      />,
    );

    expect(screen.queryByText('submit_tool_approval_decision')).toBeNull();
    expect(screen.getByText('The calculator result is 35.')).toBeInTheDocument();
  });

  it('renders multiple assistant text content items as compact message items', () => {
    const { container } = render(
      <Message
        message={{
          id: 'assistant-message-multi-text',
          role: 'assistant',
          isStreaming: false,
          content: [
            { type: 'text', contentItemId: 'text-1', text: 'First sentence.' },
            { type: 'text', contentItemId: 'text-2', text: 'Second sentence.' },
          ],
        } as any}
      />,
    );

    expect(screen.getByText('First sentence.')).toBeInTheDocument();
    expect(screen.getByText('Second sentence.')).toBeInTheDocument();
    expect(container.querySelectorAll('.message.assistant > .message-content-item--text')).toHaveLength(2);
    expect(container.querySelectorAll('.message.assistant > .markdown p')).toHaveLength(2);
  });

  it('keeps approval text, tool card, and final text in one compact assistant stack', () => {
    const { container } = render(
      <Message
        message={{
          id: 'assistant-message-approval-stack',
          role: 'assistant',
          isStreaming: true,
          content: [
            { type: 'text', contentItemId: 'approval-intro', text: 'Sure, I will call the tool.' },
            {
              type: 'tool_invocation',
              toolInvocationId: 'tool-approval',
              contentItemId: 'tool-content',
              toolId: 'approval_demo',
              functionName: 'approval_required_calculator',
              status: 'requires_approval',
            },
            { type: 'text', contentItemId: 'approval-prompt', text: 'Please approve or deny.' },
          ],
        } as any}
      />,
    );

    const children = Array.from(container.querySelector('.message.assistant')?.children ?? [])
      .map((element) => (element as HTMLElement).className);

    expect(children.slice(0, 3)).toEqual([
      'message-content-item message-content-item--text markdown',
      'tool-invocation-block',
      'message-content-item message-content-item--text markdown',
    ]);
    expect(screen.getByText('Sure, I will call the tool.')).toBeInTheDocument();
    expect(screen.getByText('approval_required_calculator')).toBeInTheDocument();
    expect(screen.getByText('Please approve or deny.')).toBeInTheDocument();
  });

  it('keeps intermediate text, tool card, and final text as compact ordered content items', () => {
    const { container } = render(
      <Message
        message={{
          id: 'assistant-message-intermediate-tool-stack',
          role: 'assistant',
          isStreaming: true,
          content: [
            { type: 'intermediate_text', contentItemId: 'intro', text: 'Preparing a calculation.' },
            {
              type: 'tool_invocation',
              toolInvocationId: 'tool-intermediate',
              contentItemId: 'tool-content',
              toolId: 'approval_demo',
              functionName: 'approval_required_calculator',
              status: 'requires_approval',
            },
            { type: 'text', contentItemId: 'prompt', text: 'Please approve it.' },
          ],
        } as any}
      />,
    );

    const children = Array.from(container.querySelector('.message.assistant')?.children ?? [])
      .map((element) => (element as HTMLElement).className);

    expect(children.slice(0, 3)).toEqual([
      'message-content-item message-content-item--intermediate_text intermediate-content',
      'tool-invocation-block',
      'message-content-item message-content-item--text markdown',
    ]);
    expect(screen.getByText('Preparing a calculation.')).toBeInTheDocument();
    expect(screen.getByText('approval_required_calculator')).toBeInTheDocument();
    expect(screen.getByText('Please approve it.')).toBeInTheDocument();
  });

  it('renders reasoning content items as separate ordered blocks', () => {
    const { container } = render(
      <Message
        message={{
          id: 'assistant-message-4',
          role: 'assistant',
          isStreaming: false,
          content: [
            { type: 'reasoning_text', text: 'First reasoning block' },
            { type: 'intermediate_text', text: 'Calling a tool' },
            { type: 'reasoning_text', text: 'Second reasoning block' },
            { type: 'text', text: 'Final answer' },
          ],
        } as any}
      />,
    );

    expect(screen.getByRole('button', { name: /show reasoning \(1\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /show reasoning \(2\)/i })).toBeInTheDocument();
    expect(container.querySelectorAll('.reasoning-container')).toHaveLength(2);

    const contentOrder = Array.from(container.querySelector('.message.assistant')?.children ?? [])
      .map((element) => element.className);

    expect(contentOrder.slice(0, 4)).toEqual([
      'reasoning-container',
      'message-content-item message-content-item--intermediate_text intermediate-content',
      'reasoning-container',
      'message-content-item message-content-item--text markdown',
    ]);
  });

  it('renders completed reasoning between tool invocations', () => {
    render(
      <Message
        message={{
          id: 'assistant-message-tool-reasoning',
          role: 'assistant',
          isStreaming: false,
          content: [
            {
              type: 'tool_invocation',
              toolInvocationId: 'tool-1',
              contentItemId: 'tool-content-1',
              toolId: 'localAgent',
              functionName: 'local_agent_get_display_info',
              status: 'completed'
            },
            { type: 'reasoning_text', contentItemId: 'reasoning-1', text: 'I found two displays and need a screenshot.' },
            {
              type: 'tool_invocation',
              toolInvocationId: 'tool-2',
              contentItemId: 'tool-content-2',
              toolId: 'localAgent',
              functionName: 'local_agent_take_screenshot',
              status: 'completed'
            },
            { type: 'text', contentItemId: 'text-1', text: 'Done.' },
          ],
        } as any}
      />,
    );

    expect(screen.getByText('local_agent_get_display_info')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /show reasoning/i })).toBeInTheDocument();
    expect(screen.getByText('local_agent_take_screenshot')).toBeInTheDocument();
    expect(screen.getByText('Done.')).toBeInTheDocument();
  });

  it('renders completed reasoning before REST run tool cards when content is ordered that way', () => {
    const { container } = render(
      <Message
        message={{
          id: 'assistant-message-reasoning-before-tools',
          role: 'assistant',
          isStreaming: false,
          content: [
            { type: 'reasoning_text', contentItemId: 'reasoning-1', text: 'I will call the weather tool three times.' },
            {
              type: 'tool_invocation',
              toolInvocationId: 'tool-1',
              contentItemId: 'tool-content-1',
              toolId: 'weather',
              functionName: 'get_current_weather',
              status: 'completed'
            },
            {
              type: 'tool_invocation',
              toolInvocationId: 'tool-2',
              contentItemId: 'tool-content-2',
              toolId: 'weather',
              functionName: 'get_current_weather',
              status: 'completed'
            },
            { type: 'text', contentItemId: 'text-1', text: 'Called it 3 random times.' },
          ],
        } as any}
      />,
    );

    expect(screen.getByRole('button', { name: /show reasoning/i })).toBeInTheDocument();
    expect(screen.getAllByText('get_current_weather')).toHaveLength(2);
    expect(screen.getByText('Called it 3 random times.')).toBeInTheDocument();

    const children = Array.from(container.querySelector('.message.assistant')?.children ?? [])
      .map((element) => (element as HTMLElement).className);

    expect(children.slice(0, 4)).toEqual([
      'reasoning-container',
      'tool-invocation-block',
      'tool-invocation-block',
      'message-content-item message-content-item--text markdown',
    ]);
  });

  it('keeps the reasoning toggle on one line above a one-character answer', () => {
    const messageStyles = readFileSync(resolve('src/components/Chat/Messages/Message.css'), 'utf8');
    render(<>
      <style>{messageStyles}</style>
      <Message message={{ role: 'assistant', content: [
        { type: 'reasoning_text', text: 'Counted.' },
        { type: 'text', text: '7' },
      ] }} />
    </>);

    const toggle = screen.getByRole('button', { name: 'Show Reasoning' });
    expect(getComputedStyle(toggle).whiteSpace).toBe('nowrap');
    fireEvent.click(toggle);
    expect(getComputedStyle(screen.getByRole('button', { name: 'Hide Reasoning' })).whiteSpace).toBe('nowrap');
  });

  it('isolates reused reasoning IDs across waits and preserves the selected section on hydration', () => {
    const message: ChatMessage = {
      id: 'resumed-assistant',
      role: 'assistant',
      isStreaming: false,
      content: Array.from({ length: 24 }, (_, index) => ({
        type: 'reasoning_text' as const,
        contentItemId: index < 20 ? 'gaia_reasoning_1' : `gaia_reasoning_${index}`,
        text: `Summary ${index + 1}`,
      })),
    };
    const { rerender } = render(<Message message={message} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show Reasoning (20)' }));
    expect(screen.getAllByRole('button', { expanded: true })).toEqual([
      screen.getByRole('button', { name: 'Hide Reasoning (20)' }),
    ]);
    rerender(<Message message={{ ...message, content: [
      { type: 'intermediate_text', text: 'Progress' }, ...message.content,
    ] }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show Reasoning (13)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide Reasoning (20)' }));
    expect(screen.getAllByRole('button', { expanded: true })).toEqual([
      screen.getByRole('button', { name: 'Hide Reasoning (13)' }),
    ]);
  });

  it('allows multiple reasoning blocks to stay open at once', () => {
    render(
      <Message
        message={{
          id: 'assistant-message-5',
          role: 'assistant',
          isStreaming: false,
          content: [
            { type: 'reasoning_text', text: 'First reasoning block' },
            { type: 'reasoning_text', text: 'Second reasoning block' },
          ],
        } as any}
      />,
    );

    expect(screen.getAllByRole('button', { name: /show reasoning/i })).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: /show reasoning \(1\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /show reasoning \(2\)/i }));

    expect(screen.getByText('First reasoning block')).toBeInTheDocument();
    expect(screen.getByText('Second reasoning block')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /hide reasoning/i })).toHaveLength(2);
    expect(screen.getAllByText(/reasoning \([12]\)/i)).toHaveLength(2);
  });

  it('hides reasoning content when reasoning summaries are disabled', () => {
    render(
      <Message
        showReasoningText={false}
        message={{
          id: 'assistant-message-6',
          role: 'assistant',
          isStreaming: false,
          reasoningText: 'Streaming reasoning block',
          content: [
            { type: 'reasoning_text', text: 'Persisted reasoning block' },
            { type: 'text', text: 'Final answer' },
          ],
        } as any}
      />,
    );

    expect(screen.queryByRole('button', { name: /show reasoning/i })).toBeNull();
    expect(screen.queryByText('Persisted reasoning block')).toBeNull();
    expect(screen.queryByText('Streaming reasoning block')).toBeNull();
    expect(screen.getByText('Final answer')).toBeInTheDocument();
  });

  it('does not render transient reasoning when finalized reasoning already represents it', () => {
    const { container } = render(
      <Message
        message={{
          id: 'assistant-message-7',
          role: 'assistant',
          isStreaming: true,
          reasoningText: 'First reasoning block',
          content: [
            { type: 'reasoning_text', contentItemId: 'gaia_reasoning_1', text: 'First reasoning block' },
            { type: 'text', contentItemId: 'gaia_text_1', text: 'Final answer' },
          ],
        } as any}
      />,
    );

    expect(screen.getByRole('button', { name: /show reasoning/i })).toBeInTheDocument();
    expect(container.querySelectorAll('.reasoning-container')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /show reasoning \(2\)/i })).toBeNull();
  });
});
