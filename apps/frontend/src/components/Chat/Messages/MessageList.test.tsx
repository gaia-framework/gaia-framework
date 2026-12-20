import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import MessageList from './MessageList';
import { RunDock } from '../Companion/RunDock';
import { MemoryRouter } from 'react-router-dom';
import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import type { ChatMessage } from '../../../types';
import type { MessageContentAnnotation } from './Message';
import { voiceTaskPresentation } from '../../../services/voice/VoiceTaskPresentation';

vi.mock('./Message', () => ({
  default: ({ message, renderImages, contentAnnotations }: {
    message: ChatMessage;
    contentAnnotations?: ReadonlyMap<ChatMessage['content'][number], MessageContentAnnotation>;
    renderImages?: (images: Array<ChatMessage['content'][number] & { type: 'image'; url: string }>) => React.ReactNode;
  }) => {
    const images = message.content.filter(
      (item): item is typeof item & { type: 'image'; url: string } => item.type === 'image' && typeof item.url === 'string',
    );
    const text = message.content.map(item => item.type === 'text' && 'text' in item ? item.text : '').join('');

    return <span>
      {Array.from(contentAnnotations?.values() ?? []).map((annotation, index) => <span key={index}>{annotation.before}{annotation.after}</span>)}
      {text}
      {message.content.filter(item => item.type === 'tool_invocation').map((item, index) => <span key={index}>{item.functionName}</span>)}
      {message.role === 'assistant' && images.length > 0 && renderImages?.(images)}
    </span>;
  },
}));

vi.mock('../../Modals/ImageModal', () => ({
  default: ({ imageSrc }: { imageSrc: string }) => <div role="dialog" aria-label="Image preview">{imageSrc}</div>,
}));

describe('MessageList', () => {
  it('preserves interactive answer state when a saved transcript replaces the temporary message', () => {
    const call = {
      type: 'tool_invocation', toolId: 'interactiveAnswers', functionName: 'present_ui',
      toolInvocationId: 'a1', status: 'completed',
    } as const;
    const view = render(<MessageList conversationId="one" messages={[
      { role: 'assistant', renderKey: 'temporary', isStreaming: true, content: [call] },
    ]} />);
    const answer = screen.getByText('present_ui');
    const saved = { role: 'assistant', id: 'saved', content: [{ ...call }] };

    view.rerender(<MessageList conversationId="one" messages={[saved]} />);
    expect(screen.getByText('present_ui')).toBe(answer);

    view.rerender(<MessageList conversationId="two" messages={[saved]} />);
    expect(screen.getByText('present_ui')).not.toBe(answer);
  });

  it('keeps a saved source-only message visible with technical tools hidden', () => {
    const view = render(<MessageList showToolInvocations={false} messages={[{ id: 'sources', role: 'assistant',
      webSources: { version: 1, entries: [{ sourceRef: 'saved', toolInvocationId: 'lookup', url: 'https://example.com',
        observedKind: 'search_result', observedAt: '2026-10-20T12:00:00Z', citedInAnswer: false }] },
      content: [{ type: 'tool_invocation', toolInvocationId: 'lookup', toolId: 'web', functionName: 'web_search', status: 'completed' }],
    }]} />);

    expect(view.container.querySelectorAll('.message-container')).toHaveLength(1);
  });

  it('keeps the report tool and its realtime successor answer visible together', () => {
    const report = { id: 'report', subagentId: 'worker', childRunId: 'child', parentRunId: 'parent', sequence: 1,
      message: 'The check is complete', createdAt: '2026-10-24T06:00:00Z' };
    const records: ChatMessage[] = [{ id: 'tool-message', runId: 'child', role: 'assistant', realtime: { source: { timelineItemId: 'reported' } },
      content: [{ type: 'tool_invocation', toolInvocationId: 'call', toolId: 'subagents', functionName: 'subagent_report', status: 'completed', displayResult: { value: report } }] },
    { id: 'final', role: 'assistant', realtimePreviousItemId: 'reported', content: [{ type: 'text', text: 'The verified final answer' }] }];

    render(<MessageList messages={records} />);

    expect(screen.getByText('subagent_report')).toBeVisible();
    expect(screen.getByText('The verified final answer')).toBeVisible();
    expect(records[0].content).toHaveLength(1);
  });

  it('uses one Run status above its first assistant activity, including annotations, without moving tool or answer messages', () => {
    const run = { id: 'child', conversationId: 'chat', status: 'completed' as const, createdAt: '2026-10-24T06:00:00Z', completedAt: '2026-10-24T06:00:06Z', resultMessageId: 'final' };
    const messages: ChatMessage[] = [{ id: 'call', runId: 'child', role: 'assistant', content: [
      { type: 'tool_invocation', toolInvocationId: 'report', toolId: 'subagents', functionName: 'subagent_report', status: 'completed' }] },
    { id: 'final', runId: 'child', role: 'assistant', content: [{ type: 'text', text: 'Final answer' }] }];
    const { container } = render(<MessageList messages={messages} runs={[run]} beforeMessage={(_message, index) => index === 0 ? <p>Saved progress at this boundary</p> : null} />);

    expect(screen.getAllByRole('group', { name: 'Run status' })).toHaveLength(1);
    const text = container.textContent!;

    expect(text.indexOf('Completed')).toBeLessThan(text.indexOf('Saved progress at this boundary'));
    expect(text.indexOf('Saved progress at this boundary')).toBeLessThan(text.indexOf('subagent_report'));
    expect(text.indexOf('subagent_report')).toBeLessThan(text.indexOf('Final answer'));
  });

  it('places outcome metadata inside its final message above the answer without replacing content', () => {
    const messages: ChatMessage[] = [{ id: 'final', role: 'assistant', content: [{ type: 'text', text: 'Verified answer' }] }];

    render(<MessageList messages={messages} messageHeader={() => <small>Completed · 6s</small>} />);
    const answer = screen.getByText('Verified answer');
    const outcome = screen.getByText('Completed · 6s');

    expect(answer.closest('.message-container')).toContainElement(outcome);
    expect(outcome.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('forwards annotations for exact canonical content items without splitting their message', () => {
    const answer: ChatMessage['content'][number] = { type: 'text', text: 'Canonical answer' };
    const messages: ChatMessage[] = [{ id: 'canonical', role: 'assistant', content: [answer] }];
    const annotations = vi.fn().mockReturnValue(new Map([[answer, { before: <small>Completed metadata</small> }]]));

    render(<MessageList messages={messages} messageContentAnnotations={annotations} />);

    expect(annotations).toHaveBeenCalledWith(messages[0], 0);
    expect(screen.getByText('Canonical answer').closest('.message-container')).toContainElement(screen.getByText('Completed metadata'));
    expect(messages[0].content).toEqual([answer]);
  });

  it('focuses the exact instruction after it arrives, opens long content, and does not refocus or reopen it on polling', async () => {
    const task = 'Read the complete original instructions. '.repeat(12);
    const messages: ChatMessage[] = [{ id: 'original-request', role: 'user', content: [{ type: 'text', text: task }] },
      { id: 'answer', role: 'assistant', content: [{ type: 'text', text: 'The original answer' }] }];
    const view = render(<MessageList messages={[]} focusedMessageId="original-request" collapseLongUserMessages />);

    view.rerender(<MessageList messages={messages} focusedMessageId="original-request" collapseLongUserMessages />);
    const instruction = screen.getByText(task.trim()).closest('.message-container')!;

    expect(instruction).toHaveFocus();
    expect(screen.getByText(task.trim())).toBeVisible();
    await userEvent.click(screen.getByText('View assignment', { selector: 'summary' }));
    view.rerender(<MessageList messages={[...messages]} focusedMessageId="original-request" collapseLongUserMessages />);

    expect(screen.getByText(task.trim())).not.toBeVisible();
    expect(screen.getByText('View assignment', { selector: 'summary' })).toHaveFocus();
    view.rerender(<MessageList messages={messages} focusedMessageId="missing-request" collapseLongUserMessages />);

    expect(screen.getByText('The original answer').closest('.message-container')).not.toHaveFocus();
  });

  it('restores instruction focus without a highlight and retains the normal highlight for new jumps', () => {
    const messages: ChatMessage[] = [{ id: 'instruction', role: 'user', content: [{ type: 'text', text: 'Original instruction' }] }];
    const view = render(<MessageList messages={messages} focusedMessageId="instruction" highlightFocusedMessage={false} />);
    const instruction = screen.getByText('Original instruction').closest('.message-container')!;

    expect(instruction).toHaveFocus();
    expect(instruction).toHaveClass('message-container--inspection-focus');
    expect(instruction).not.toHaveClass('message-container--inspection-highlight');
    view.rerender(<MessageList messages={messages} focusedMessageId="instruction" />);

    expect(instruction).toHaveClass('message-container--inspection-highlight');
  });

  it('keeps timeline annotations in order even before hidden messages without splitting the full transcript', () => {
    const messages: ChatMessage[] = [
      { id: 'hidden', role: 'assistant', content: [] },
      { id: 'answer', role: 'assistant', content: [{ type: 'text', text: 'One canonical answer' }] },
    ];
    const { container } = render(<MessageList messages={messages} beforeMessage={(_message, index) => <p>{index ? 'Worker update' : 'Assignment divider'}</p>} />);

    expect(container.textContent).toBe('Assignment dividerWorker updateOne canonical answer');
    expect(screen.getAllByText('One canonical answer')).toHaveLength(1);
  });

  it('keeps long worker assignments and attachments available without hiding progress updates', async () => {
    const task = 'Inspect the workspace and retain all of these instructions. '.repeat(8);
    const messages: ChatMessage[] = [
      { id: 'assignment', role: 'user', content: [{ type: 'text', text: task }, { type: 'image', url: '/assignment.png' }] },
      { id: 'progress', role: 'assistant', content: [{ type: 'text', text: 'Verifying the result.' }] },
    ];
    const view = render(<MessageList messages={messages} collapseLongUserMessages />);

    expect(screen.getByText(task.trim())).not.toBeVisible();
    expect(screen.getByText('Verifying the result.')).toBeVisible();
    await userEvent.click(screen.getByText('View assignment', { selector: 'summary' }));

    expect(screen.getByText(task.trim())).toBeVisible();
    expect(screen.getByRole('button', { name: 'Open attachment 1' })).toBeVisible();

    view.rerender(<MessageList messages={messages} />);

    expect(screen.queryByText('View assignment')).not.toBeInTheDocument();
    expect(screen.getByText(task.trim())).toBeVisible();
  });

  it.each([
    ['waiting_for_recovery', 'Run paused for recovery'],
    ['waiting_for_budget', 'Run paused for budget'],
  ])('keeps the %s explanation after hydration and preserves partial output without typing', (statusDetail, label) => {
    const run = { id: 'run', conversationId: 'chat', status: 'running' as const,
      statusDetail, errorCode: 'run_continuation_unavailable', errorMessage: 'private provider body' };
    const messages: ChatMessage[] = [{ id: 'user', role: 'user', runId: run.id, content: [{ type: 'text', text: 'Original request' }] },
      { id: 'partial', role: 'assistant', runId: run.id, isStreaming: true, content: [{ type: 'text', text: 'Saved partial answer' }] }];
    const props = { messages, runs: [run], showRunStatusAndDuration: false, showTypingIndicator: true,
      pendingRun: { runId: run.id, conversationId: 'chat', createdAt: 'local', recoveryState: 'attached' as const } };
    const { container, unmount } = render(<MessageList {...props} />);

    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText('Original request')).toBeVisible();
    expect(screen.getByText('Saved partial answer')).toBeVisible();
    expect(container.querySelector('.typing-message-container')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Run status' })).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    unmount();
    const reloaded = render(<MessageList messages={messages} runs={[run, run]} showRunStatusAndDuration={false} showTypingIndicator />);

    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText('Saved partial answer')).toBeVisible();
    expect(reloaded.container.querySelector('.typing-message-container')).toBeNull();
  });

  it('leaves voice messages in their existing presentation without adding an orphan Run row', () => {
    const run = { id: 'voice-run', conversationId: 'chat', status: 'running' as const, createdAt: '2026-10-20T12:00:00Z' };

    render(<MessageList messages={[{ id: 'spoken', role: 'assistant', runId: run.id,
      voice: { sessionId: 'call', kind: 'spoken' }, content: [{ type: 'text', text: 'Spoken reply' }] }]} runs={[run]}
      pendingRun={{ runId: run.id, conversationId: 'chat', createdAt: 'local-bookkeeping', recoveryState: 'attached' }} />);

    expect(screen.getByText('Spoken reply')).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Run status' })).toBeNull();
  });

  it('places one Run row above all streaming/tool/final segments and preserves every message after hydration', () => {
    const messages: ChatMessage[] = [
      { id: 'user', role: 'user', runId: 'run', content: [{ type: 'text', text: 'Question' }] },
      { id: 'intermediate', role: 'assistant', runId: 'run', content: [{ type: 'text', text: 'Checking the details' }] },
      { id: 'final', role: 'assistant', runId: 'run', content: [{ type: 'text', text: 'The answer' }] },
    ];
    const run = { id: 'run', conversationId: 'chat', status: 'completed' as const,
      resultMessageId: 'final', createdAt: '2026-10-20T12:00:00Z', completedAt: '2026-10-20T12:00:24Z' };
    const { container, rerender } = render(<MessageList messages={messages} />);

    expect(screen.queryByRole('group', { name: 'Run status' })).toBeNull();
    rerender(<MessageList messages={messages} runs={[run, run]} />);

    expect(screen.getAllByRole('group', { name: 'Run status' })).toHaveLength(1);
    expect(screen.getByText('24s')).toBeVisible();
    expect(screen.getByText('Question')).toBeVisible();
    expect(screen.getByText('Checking the details')).toBeVisible();
    expect(screen.getByText('The answer')).toBeVisible();
    expect(container.querySelector('.run-status-row')?.nextElementSibling).toHaveTextContent('Checking the details');
    rerender(<MessageList messages={messages.map(message => ({ ...message, runId: undefined }))} runs={[run]} />);

    expect(screen.getAllByRole('group', { name: 'Run status' })).toHaveLength(1);
    expect(container.querySelector('.run-status-row')?.nextElementSibling).toHaveTextContent('The answer');
  });

  it('opens a saved image with the keyboard without replacing the preview', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<MessageList messages={[{ id: 'image', role: 'user', content: [{ type: 'image', url: '/photo.png' }] }]} />);
    const image = screen.getByRole('img');

    await user.tab();

    expect(screen.getByRole('button', { name: 'Open attachment 1' })).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(screen.getByRole('dialog', { name: 'Image preview' })).toHaveTextContent('/photo.png');
    rerender(<MessageList showTypingIndicator messages={[{ id: 'image', role: 'user', content: [{ type: 'image', url: '/photo.png' }] }]} />);

    expect(screen.getByRole('img')).toBe(image);
  });

  it('renders an image-only user message without an empty text bubble', () => {
    const { container } = render(<MessageList messages={[{ role: 'user', content: [
      { type: 'image', url: '/photo.png' }, { type: 'text', text: '  ' },
    ] }]} />);
    const message = container.querySelector('.image-only-message-container');

    expect(message?.querySelector('img')).not.toBeNull();
    expect(message?.querySelector(':scope > span')).toBeNull();
  });

  it('renders a saved spoken entry when its transcript is missing', () => {
    const { container } = render(<MessageList messages={[{ id: 'clip', role: 'assistant', content: [],
      voice: { sessionId: 'call', kind: 'spoken' }, realtime: { source: { sessionId: 'call', entryId: 'entry' } } }]} />);
    expect(container.querySelector('[data-message-id="clip"]')).toBeInTheDocument();
  });

  it('keeps call recording navigation out of the transcript stream, including an empty conversation', () => {
    const view = render(<MessageList conversationId="conversation" messages={[]} />);

    expect(screen.queryByText('Call recordings')).toBeNull();
    view.rerender(<MessageList conversationId="conversation" messages={[{ role: 'assistant',
      voice: { sessionId: 'call', kind: 'spoken' }, content: [{ type: 'text', text: 'Mm-hmm.' }] }]} />);

    expect(screen.getByText('Mm-hmm.')).toBeVisible();
    expect(screen.queryByText('Call recordings')).toBeNull();
  });

  it('shows a saved voice task once and restores its task area when the call card closes', () => {
    const messages: ChatMessage[] = [
      { id: 'result', role: 'assistant', voice: { sessionId: 'session', kind: 'task_result' }, content: [{ type: 'text', text: 'Execution result' }] },
      { id: 'other', role: 'assistant', content: [{ type: 'text', text: 'Ordinary reply' }] },
    ];
    const { container } = render(<MessageList messages={messages} />);

    expect(screen.getByRole('region', { name: 'Voice task result' })).toHaveTextContent('Execution result');
    let release: () => void;

    act(() => { release = voiceTaskPresentation.present({}, 'result'); });

    expect(screen.queryByText('Execution result')).toBeNull();
    expect(screen.getByText('Ordinary reply')).toBeVisible();
    act(() => release());

    expect(screen.getAllByText('Execution result')).toHaveLength(1);
    expect(container.querySelectorAll('.voice-task-result-container')).toHaveLength(1);
  });

  it('uses CORS for GAIA media while preserving ordinary remote image loading', () => {
    render(<MessageList messages={[{ role: 'user', content: [
      { type: 'image', url: 'https://gaia.example/media/content/signed', mediaId: 'gaia-media' },
      { type: 'image', url: 'https://external.example/image.png' },
    ] }]} />);
    const images = screen.getAllByRole('img');

    expect(images[0]).toHaveAttribute('crossorigin', 'anonymous');
    expect(images[1]).not.toHaveAttribute('crossorigin');
  });

  it('loads managed external raster images through authorized delivery without a failed storage embed', async () => {
    let deliver: (url: string) => void;
    const onRefreshMediaUrl = vi.fn(() => new Promise<string>(resolve => { deliver = resolve; }));
    const messages: ChatMessage[] = [{ id: 'upload', role: 'user', content: [
      { type: 'image', mediaId: 'image', url: 'https://storage.example/private/photo.png?signature=temporary' },
      { type: 'image', url: 'https://external.example/public.png' },
    ] }];
    const { container } = render(<MessageList messages={messages} onRefreshMediaUrl={onRefreshMediaUrl} />);

    expect(onRefreshMediaUrl).toHaveBeenCalledWith('image');
    expect(container.querySelector('img[src*="storage.example"]')).toBeNull();
    expect(container.querySelector('img[src*="external.example"]')).not.toBeNull();
    await act(async () => deliver('blob:authorized-image'));

    expect(container.querySelector('img[src="blob:authorized-image"]')).not.toBeNull();
    expect(onRefreshMediaUrl).toHaveBeenCalledTimes(1);
  });

  it('loads managed external GIF history through authorized delivery without offering edit input', async () => {
    const onRefreshMediaUrl = vi.fn().mockResolvedValue('blob:authorized-gif');
    const { container } = render(<MemoryRouter><MessageList messages={[{ role: 'assistant', content: [{
      type: 'image', mediaId: 'animation', url: 'https://storage.example/private/animation.gif', mimeType: 'image/gif',
    }] }]} onRefreshMediaUrl={onRefreshMediaUrl} /></MemoryRouter>);

    await waitFor(() => expect(container.querySelector('img[src="blob:authorized-gif"]')).not.toBeNull());

    expect(onRefreshMediaUrl).toHaveBeenCalledWith('animation');
    expect(screen.queryByRole('button', { name: 'Use for edit' })).not.toBeInTheDocument();
  });

  it('shows a bounded failed preview without retrying the private storage URL', async () => {
    const onRefreshMediaUrl = vi.fn().mockRejectedValue(new Error('Unavailable'));
    const { container } = render(<MessageList messages={[{ role: 'user', content: [
      { type: 'image', mediaId: 'missing', url: 'https://storage.example/private/photo.webp' },
    ] }]} onRefreshMediaUrl={onRefreshMediaUrl} />);

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Image preview unavailable.'));

    expect(container.querySelector('img')).toBeNull();
    expect(onRefreshMediaUrl).toHaveBeenCalledTimes(1);
  });

  it.each(['lookup', 'generate_image', 'edit_image'])('keeps hidden empty %s rows out of saved and streaming history', functionName => {
    const view = (status: string, isStreaming: boolean, displayResult?: unknown) => <MessageList showToolInvocations={false}
      showTypingIndicator={isStreaming} messages={[{ role: 'assistant', isStreaming, content: [{ type: 'tool_invocation',
        toolInvocationId: 'call', functionName, status, displayResult } as any] }]} />;
    const { container, rerender } = render(view('completed', false));

    expect(container.querySelectorAll('.message-container')).toHaveLength(0);
    rerender(view('executing', true));

    expect(container.querySelectorAll('.message-container')).toHaveLength(1);
    expect(container.querySelectorAll('.typing-message-container')).toHaveLength(1);
    rerender(view('completed', false, { images: [{ type: 'image', mediaId: 'saved', url: '/saved.png' }] }));

    expect(container.querySelectorAll('.message-container')).toHaveLength(functionName === 'lookup' ? 0 : 1);
    rerender(view('failed', false));

    expect(container.querySelectorAll('.message-container')).toHaveLength(0);
  });

  it('shows edit actions on saved assistant images, never user uploads or their refreshed copies', () => {
    const view = (saved: boolean) => <MemoryRouter><MessageList messages={[
      { role: 'user', content: [saved ? { type: 'image', url: '/upload.png', mediaId: 'uploaded', urlExpiresAt: '2099-01-01T00:00:00Z' } : { type: 'image', url: '/upload.png' }] },
      { role: 'assistant', content: [{ type: 'image', url: '/generated.png', mediaId: 'generated', urlExpiresAt: '2099-01-01T00:00:00Z' }] },
      { role: 'assistant', content: [{ type: 'image', url: '/unsaved.png' }] },
    ]} /></MemoryRouter>;
    const { rerender, container } = render(view(false));

    expect(screen.getAllByRole('button', { name: 'Use for edit' })).toHaveLength(1);
    rerender(view(true));

    expect(screen.getAllByRole('button', { name: 'Use for edit' })).toHaveLength(1);
    expect(within(container.querySelector('.message-container.user') as HTMLElement)
      .queryByRole('button', { name: 'Use for edit' })).toBeNull();
    expect(screen.getAllByRole('img')).toHaveLength(3);
  });

  const approval: PendingRunApproval = {
    approvalRequestId: 'approval-1',
    checkpointId: 'checkpoint-1',
    summary: 'Approve 2 tool actions',
    status: 'pending' as const,
    createdAt: '2026-04-28T00:00:00.000Z',
    gatedToolCalls: [
      {
        providerCallId: 'call-1',
        toolName: 'send_email',
        toolArgumentsHash: '1234567890abcdef',
        summary: 'Send a message',
        approvalCategory: 'external_write',
        displayArguments: {
          value: { to: 'a@example.com', subject: 'Hello' },
          redactions: [],
          collapsed: [],
        },
        requestedPayloadPreview: { to: 'a@example.com', subject: 'Hello' },
      },
      {
        providerCallId: 'call-2',
        toolName: 'create_ticket',
        toolArgumentsHash: 'abcdef1234567890',
        summary: 'Create support ticket',
        approvalCategory: 'ticket_write',
        requestedPayloadPreview: { priority: 'high' },
      },
    ],
    completedToolCalls: [
      {
        providerCallId: 'call-safe',
        toolName: 'approval_safe_context_lookup',
        executionStatus: 'succeeded' as const,
        displayArguments: {
          value: { topic: 'parallel context' },
          redactions: [],
          collapsed: [],
        },
        requestedPayloadPreview: { topic: 'parallel context' },
        outputPreview: { topic: 'parallel context' },
      },
      {
        providerCallId: 'call-safe-failed',
        toolName: 'safe_lookup',
        executionStatus: 'failed' as const,
        displayArguments: {
          value: { query: 'lookup failure' },
          redactions: [],
          collapsed: [],
        },
        requestedPayloadPreview: { query: 'lookup failure' },
        errorPreview: 'Lookup failed',
      },
    ],
  };

  it.each([true, false])('hands off to the actual history row without replacing the answer, status enabled=%s', show => {
    const run = { id: 'current', conversationId: 'chat', status: 'completed' as const,
      createdAt: '2026-11-27T12:00:00Z', completedAt: '2026-11-27T12:00:06Z' };
    const dock = { runId: run.id, conversationId: run.conversationId, mount: vi.fn() };
    const view = (closing?: boolean) => (
      <RunDock.Provider value={closing === undefined ? null : { ...dock, closing }}>
        <MessageList conversationId="chat" runs={[run]} showRunStatusAndDuration={show}
          messages={[{ id: 'answer', role: 'assistant', runId: run.id, content: [{ type: 'text', text: 'The answer' }] }]} />
      </RunDock.Provider>
    );
    const { rerender, container } = render(view(false));
    const answer = screen.getByText('The answer');
    expect(screen.queryByText('Completed')).toBeNull();
    rerender(view(true));
    expect(container.querySelector('.run-companion-mount')).toHaveAttribute('inert');
    expect(screen.queryAllByText('6s')).toHaveLength(show ? 1 : 0);
    rerender(view());
    expect(screen.queryAllByText('6s')).toHaveLength(show ? 1 : 0);
    expect(screen.getByText('The answer')).toBe(answer);
    expect(container.querySelector('.run-companion-slot')).toBeNull();
  });

  it('uses one progress slot through approval and restores the ordinary row and controls on dismissal', () => {
    const run = { id: 'current', conversationId: 'chat', createdAt: '2026-11-27T12:00:00Z', status: 'running' as const };
    const host = document.createElement('div');
    const dock = { runId: run.id, conversationId: run.conversationId, mount: (slot: HTMLDivElement | null) => slot?.appendChild(host) };
    const decision = vi.fn();
    const view = (enabled: boolean, waiting: boolean) => (
      <RunDock.Provider value={enabled ? dock : null}>
        <MessageList conversationId="chat" runs={[run]} pendingRun={{
          runId: run.id, conversationId: 'chat', createdAt: run.createdAt, recoveryState: 'attached',
          pendingApproval: waiting ? approval : null,
        }} messages={[{ role: 'assistant', runId: run.id, isStreaming: true,
          content: waiting ? [{ type: 'text', text: 'Checking details' }] : [] }]}
          pendingApproval={waiting ? approval : null} onApprovalDecision={decision} showTypingIndicator={!waiting} />
      </RunDock.Provider>
    );
    const { rerender, container } = render(view(false, false));
    expect(screen.getByText('Running')).toBeVisible();
    expect(screen.getByRole('status', { name: 'Typing' })).toBeVisible();
    for (const waiting of [false, true]) {
      rerender(view(true, waiting));
      expect(container.querySelectorAll('.run-companion-slot')).toHaveLength(1);
      expect(container).toContainElement(host);
      expect(screen.queryByRole('group', { name: 'Run status' })).toBeNull();
      expect(screen.queryByRole('status', { name: 'Typing' })).toBeNull();
    }
    const approve = screen.getByRole('button', { name: 'Approve' });
    const reject = screen.getByRole('button', { name: 'Reject' });
    rerender(view(false, true));
    expect(screen.getByText('Waiting for approval')).toBeVisible();
    expect(container.querySelector('.run-companion-slot')).toBeNull();
    expect(approve).toBeVisible();
    expect(reject).toBeVisible();
    expect(decision).not.toHaveBeenCalled();
  });

  it('hides only Run status rows while preserving messages, tool activity, approvals and failure actions', () => {
    const messages: ChatMessage[] = [
      { id: 'question', role: 'user', runId: 'completed', content: [{ type: 'text', text: 'Question' }] },
      { id: 'tools', role: 'assistant', runId: 'completed', content: [
        { type: 'text', text: 'Checking details' },
        { type: 'tool_invocation', toolId: 'lookup', toolInvocationId: 'lookup', functionName: 'lookup', status: 'completed' },
      ] },
      { id: 'answer', role: 'assistant', runId: 'completed', content: [{ type: 'text', text: 'The answer' }] },
    ];
    const runs = [
      { id: 'completed', conversationId: 'chat', status: 'completed' as const, createdAt: '2026-10-20T12:00:00Z', completedAt: '2026-10-20T12:00:24Z' },
      { id: 'pending', conversationId: 'chat', status: 'running' as const, createdAt: '2026-10-20T12:01:00Z' },
    ];
    const onApprovalDecision = vi.fn();
    const onRetryRun = vi.fn();
    const failure = { runId: 'completed', code: 'provider_timeout', message: 'The provider timed out.',
      retryable: true, createdAt: 1, retryDraft: 'Question' };
    const view = (showRunStatusAndDuration?: boolean) => <MessageList messages={messages} runs={runs}
      showRunStatusAndDuration={showRunStatusAndDuration}
      pendingRun={{ runId: 'pending', conversationId: 'chat', createdAt: 'local-bookkeeping', recoveryState: 'attached' }}
      pendingApproval={approval} onApprovalDecision={onApprovalDecision} runFailures={[failure]} onRetryRun={onRetryRun} />;
    const { container, rerender } = render(view());

    expect(screen.getAllByRole('group', { name: 'Run status' })).toHaveLength(2);
    const messageNodes = [...container.querySelectorAll('.message-container')];
    const toolMessage = container.querySelector('.tool-activity-message-container');

    rerender(view(false));

    expect(screen.queryByRole('group', { name: 'Run status' })).toBeNull();
    expect([...container.querySelectorAll('.message-container')]).toEqual(messageNodes);
    expect(container.querySelector('.tool-activity-message-container')).toBe(toolMessage);
    expect(screen.getByText('Question')).toBeVisible();
    expect(screen.getByText('Checking details')).toBeVisible();
    expect(screen.getByText('The answer')).toBeVisible();
    expect(screen.getByText('The provider timed out.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(onRetryRun).toHaveBeenCalledWith(failure);
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(onApprovalDecision).toHaveBeenCalledWith('reject');

    rerender(view(true));

    expect(screen.getAllByRole('group', { name: 'Run status' })).toHaveLength(2);
    expect([...container.querySelectorAll('.message-container')]).toEqual(messageNodes);
  });

  it('restores a deadline notice beside its persisted answer and prefers the live notice when present', () => {
    const run = { id: 'expired', conversationId: 'c', status: 'failed' as const, errorCode: 'execution_deadline_exceeded',
      errorMessage: 'The execution deadline elapsed.', resultMessageId: 'reply' };
    const messages = [{ id: 'reply', role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Partial answer' }] }];
    const { rerender } = render(<MessageList messages={messages} runs={[run]} />);
    expect(screen.getByText(run.errorMessage)).toBeVisible();
    rerender(<MessageList messages={messages} runs={[run]} runFailures={[{ runId: run.id, code: run.errorCode,
      message: 'Live deadline notice', createdAt: 1, retryable: false }]} />);
    expect(screen.getAllByText('Run time limit reached')).toHaveLength(1);
    expect(screen.getByText('Live deadline notice')).toBeVisible();
  });

  it('renders a failure after its Run turn instead of after newer messages', () => {
    const { container } = render(
      <div className="App light">
        <MessageList
          messages={[
            { role: 'user', runId: 'run-1', content: [{ type: 'text', text: 'First request' }] },
            { role: 'assistant', runId: 'run-1', content: [{ type: 'text', text: 'Partial answer' }], isIncomplete: true },
            { role: 'user', runId: 'run-2', content: [{ type: 'text', text: 'Second request' }] },
            { role: 'assistant', runId: 'run-2', content: [{ type: 'text', text: 'Successful answer' }] },
          ]}
          runFailures={[{
            runId: 'run-1',
            code: 'provider_timeout',
            message: 'The provider timed out.',
            retryable: true,
            createdAt: 1,
          }]}
        />
      </div>,
    );

    const timeline = [...container.querySelectorAll('.message-container, .run-failure-notice')];

    expect(timeline).toHaveLength(5);
    expect(timeline[2]).toHaveClass('run-failure-notice');
  });

  it('renders the tool approval message and wires decision buttons', () => {
    const onApprovalDecision = vi.fn();

    render(
      <div className="App light">
        <MessageList
          messages={[]}
          pendingApproval={approval}
          onApprovalDecision={onApprovalDecision}
        />
      </div>,
    );

    expect(screen.getByText('Approve 2 tool actions')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(onApprovalDecision).toHaveBeenNthCalledWith(1, 'reject');
    expect(screen.getByRole('button', { name: 'Rejecting...' })).toBeDisabled();
  });

  it('keeps inline tool approval content inside the normal assistant message container', () => {
    const { container } = render(
      <div className="App light">
        <MessageList
          messages={[
            {
              role: 'assistant',
              content: [
                { type: 'text', text: 'Preparing the approval.' },
                {
                  type: 'tool_invocation',
                  toolInvocationId: 'tool-inline',
                  toolId: 'approval_demo',
                  functionName: 'approval_required_calculator',
                  status: 'requires_approval',
                },
                { type: 'text', text: 'Please approve or deny.' },
              ],
              isStreaming: true,
            },
          ]}
        />
      </div>,
    );

    expect(container.querySelectorAll('.message-container.assistant.tool-activity-message-container')).toHaveLength(1);
    expect(container.querySelectorAll('.approval-message-container')).toHaveLength(0);
  });

  it('keeps standalone pending approval message container separate', () => {
    const { container } = render(
      <div className="App light">
        <MessageList
          messages={[]}
          pendingApproval={approval}
          onApprovalDecision={vi.fn()}
        />
      </div>,
    );

    expect(container.querySelectorAll('.message-container.assistant.approval-message-container')).toHaveLength(1);
    expect(container.querySelectorAll('.tool-activity-message-container')).toHaveLength(0);
  });

  it('restores decision buttons when the approval decision request fails', async () => {
    const onApprovalDecision = vi.fn().mockRejectedValue(new Error('network'));

    render(
      <div className="App light">
        <MessageList
          messages={[]}
          pendingApproval={approval}
          onApprovalDecision={onApprovalDecision}
        />
      </div>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(screen.getByRole('button', { name: 'Approving...' })).toBeDisabled();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Approve' })).not.toBeDisabled();
    });

    expect(screen.getByRole('button', { name: 'Reject' })).not.toBeDisabled();
  });

  it('allows a server-recovered approval after withdrawal without letting an old rejection unlock the new submission', async () => {
    let rejectOld!: (error: Error) => void;
    const onApprovalDecision = vi.fn().mockReturnValueOnce(new Promise<void>((_resolve, reject) => { rejectOld = reject; }))
      .mockReturnValue(new Promise<void>(() => undefined));
    const view = render(<MessageList messages={[]} pendingApproval={approval} onApprovalDecision={onApprovalDecision} />);

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));

    expect(onApprovalDecision).toHaveBeenCalledTimes(1);
    view.rerender(<MessageList messages={[]} pendingApproval={null} onApprovalDecision={onApprovalDecision} />);
    view.rerender(<MessageList messages={[]} pendingApproval={{ ...approval }} onApprovalDecision={onApprovalDecision} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(onApprovalDecision).toHaveBeenCalledTimes(2);
    rejectOld(new Error('Old request failed'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approving...' })).toBeDisabled());

    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
  });

  it('does not render empty streaming assistant placeholders', () => {
    const { container } = render(
      <div className="App light">
        <MessageList
          messages={[
            {
              role: 'user',
              content: [{ type: 'text', text: 'hello' }],
            },
            {
              role: 'assistant',
              content: [{ type: 'text', text: '' }],
              isStreaming: true,
            },
          ]}
        />
      </div>,
    );

    expect(container.querySelectorAll('.message-container')).toHaveLength(1);
  });

  it('renders the typing indicator in the empty streaming assistant placeholder slot', () => {
    const { container } = render(
      <div className="App light">
        <MessageList
          showTypingIndicator
          messages={[
            {
              role: 'user',
              content: [{ type: 'text', text: 'another' }],
            },
            {
              role: 'assistant',
              content: [{ type: 'text', text: '' }],
              isStreaming: true,
            },
          ]}
        />
      </div>,
    );

    expect(container.querySelectorAll('.message-container')).toHaveLength(2);
    expect(container.querySelector('.message-container.assistant .typing-indicator')).not.toBeNull();
  });

  it.each(['queued', 'running'] as const)('keeps the typing dots directly below the %s run while the placeholder acquires its ID', status => {
    const run = { id: 'current', conversationId: 'chat', status, createdAt: '2026-11-27T12:00:00Z' };
    const props = { runs: [run], pendingRun: { runId: run.id, conversationId: 'chat', createdAt: run.createdAt, recoveryState: 'attached' as const }, showTypingIndicator: true };
    const view = render(<MessageList {...props} messages={[]} />);
    const assertPlacement = () => {
      const dots = screen.getByRole('status', { name: 'Typing' });
      expect(view.container.querySelector('.run-status-row')?.nextElementSibling).toContainElement(dots);
    };
    assertPlacement();
    const placeholder: ChatMessage = { role: 'assistant', isStreaming: true, content: [] };
    view.rerender(<MessageList {...props} messages={[placeholder]} />);
    assertPlacement();
    view.rerender(<MessageList {...props} messages={[{ ...placeholder, runId: run.id }]} />);
    assertPlacement();
  });

  it('does not render a realtime child before its hidden predecessor has transcript text', () => {
    const hiddenUser = {
      role: 'user' as const,
      content: [{ type: 'text' as const, text: '' }],
      realtime: { source: { sessionId: 'rt-session-1', timelineItemId: 'item-user-1' } },
    };
    const assistant = {
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text: 'Hi, I am GAIA.' }],
      realtimePreviousItemId: 'item-user-1',
      realtime: { source: { sessionId: 'rt-session-1', timelineItemId: 'item-assistant-1' } },
    };

    const { container, rerender } = render(
      <div className="App light">
        <MessageList messages={[hiddenUser, assistant]} />
      </div>,
    );

    expect(container.querySelectorAll('.message-container')).toHaveLength(0);

    rerender(
      <div className="App light">
        <MessageList messages={[
          { ...hiddenUser, content: [{ type: 'text', text: 'Hey, how are you?' }] },
          assistant,
        ]} />
      </div>,
    );

    expect(container.querySelectorAll('.message-container')).toHaveLength(2);
  });

  it('keeps first-match realtime predecessor semantics when timeline item ids are duplicated', () => {
    const hiddenFirstUser = {
      role: 'user' as const,
      content: [{ type: 'text' as const, text: '' }],
      realtime: { source: { sessionId: 'rt-session-1', timelineItemId: 'item-user-1' } },
    };
    const visibleDuplicateUser = {
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'Visible duplicate transcript' }],
      realtime: { source: { sessionId: 'rt-session-1', timelineItemId: 'item-user-1' } },
    };
    const assistant = {
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text: 'Hi, I am GAIA.' }],
      realtimePreviousItemId: 'item-user-1',
      realtime: { source: { sessionId: 'rt-session-1', timelineItemId: 'item-assistant-1' } },
    };

    const { container } = render(
      <div className="App light">
        <MessageList messages={[hiddenFirstUser, visibleDuplicateUser, assistant]} />
      </div>,
    );

    expect(container.querySelectorAll('.message-container')).toHaveLength(1);
    expect(container.querySelectorAll('.message-container.user')).toHaveLength(1);
    expect(container.querySelectorAll('.message-container.assistant')).toHaveLength(0);
  });

  it.each(['completed', 'failed'] as const)('keeps realtime follow-up text when its %s technical predecessor is hidden', (status) => {
    const predecessor = {
      role: 'assistant' as const,
      content: [{ type: 'tool_invocation' as const, toolId: 'fixture', toolInvocationId: 'call', functionName: 'fixture_tool', status }],
      realtime: { source: { sessionId: 'session', timelineItemId: 'predecessor' } },
    };
    const child = {
      role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Follow-up' }],
      realtimePreviousItemId: 'predecessor',
      realtime: { source: { sessionId: 'session', timelineItemId: 'child' } },
    };
    const { container, rerender } = render(<MessageList messages={[predecessor, child]} showToolInvocations={false} />);

    expect(container.querySelectorAll('.message-container')).toHaveLength(1);
    expect(container.textContent).toContain('Follow-up');
    rerender(<MessageList messages={[predecessor, child]} showToolInvocations />);

    expect(container.querySelectorAll('.message-container')).toHaveLength(2);
    rerender(<MessageList messages={[
      { ...predecessor, content: [...predecessor.content, { type: 'text', text: 'Result' }] }, child,
    ]} showToolInvocations={false} />);

    expect(container.querySelectorAll('.message-container')).toHaveLength(2);
  });

  it('normalizes raw base64 image content before rendering it', () => {
    const rawBase64Image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';

    const { container } = render(
      <div className="App light">
        <MessageList
          messages={[
            {
              role: 'user',
              content: [
                { type: 'text', text: 'see attached' },
                { type: 'image', url: rawBase64Image },
              ],
            },
          ]}
        />
      </div>,
    );

    expect(container.querySelector('img')?.getAttribute('src')).toBe(`data:image/png;base64,${rawBase64Image}`);
  });

  it('previews animated GIF output without advertising it as an editable input', () => {
    render(<MemoryRouter><MessageList messages={[{
      role: 'assistant',
      content: [
        { type: 'image', mediaId: 'still', url: '/still.png', mimeType: 'image/png' },
        { type: 'image', mediaId: 'animation', url: '/animation.gif', mimeType: 'image/gif' },
      ],
    }]} /></MemoryRouter>);
    expect(screen.getAllByRole('img')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Use for edit' })).toHaveLength(1);
  });

  it('stops a failed image refresh loop until one replacement delivery succeeds', async () => {
    const onRefreshMediaUrl = vi.fn()
      .mockResolvedValueOnce('https://delivery.example/image-2')
      .mockResolvedValueOnce('https://delivery.example/image-3');
    const { container } = render(
      <div className="App light">
        <MessageList
          messages={[{
            id: 'assistant-image-message',
            role: 'assistant',
            content: [{
              type: 'image',
              mediaId: 'media-image-1',
              url: 'https://delivery.example/image-1',
              urlExpiresAt: '2026-08-10T12:00:00.000Z',
            }],
          }]}
          onRefreshMediaUrl={onRefreshMediaUrl}
        />
      </div>,
    );

    const image = container.querySelector('img') as HTMLImageElement;

    fireEvent.error(image);
    await waitFor(() => expect(image.src).toBe('https://delivery.example/image-2'));

    fireEvent.error(image);

    expect(onRefreshMediaUrl).toHaveBeenCalledTimes(1);

    fireEvent.load(image);
    fireEvent.error(image);
    await waitFor(() => expect(image.src).toBe('https://delivery.example/image-3'));

    expect(onRefreshMediaUrl).toHaveBeenCalledTimes(2);
  });
});
