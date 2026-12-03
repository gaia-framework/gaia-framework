import { Fragment } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RunDto, SubagentDto, SubagentReportDto } from '@gaia-framework/browser-sdk';
import type { ChatMessage } from '../../../types';
import type { MessageContentAnnotation } from '../Messages/Message';
import { SubagentActivityTimeline } from './SubagentActivityTimeline';
import { assignmentActivity, assignmentMessage, assignmentOutcome, uniqueSubagents } from './subagentAssignments';
import { subagentTimeline } from './subagentTimeline';
import { RunStatusRow } from '../Runs/RunStatusRow';
import { runStatusAnchors } from '../../../utils/runStatusAnchors';

vi.mock('../Messages/Message', () => ({ default: ({ message }: { message: ChatMessage }) => <div className="message assistant">{message.content.map(item => 'text' in item ? item.text : '').join(' ')}</div> }));
vi.mock('../Messages/MessageList', () => ({ default: ({ messages, runs: history = [], beforeMessage, messageHeader, messageContentAnnotations, focusedMessageId, highlightFocusedMessage = true, onRefreshMediaUrl }: {
  messages: ChatMessage[]; runs?: RunDto[]; beforeMessage: (message: ChatMessage, index: number) => React.ReactNode; focusedMessageId?: string;
  highlightFocusedMessage?: boolean;
  messageHeader?: (message: ChatMessage, index: number) => React.ReactNode;
  messageContentAnnotations: (message: ChatMessage, index: number) => ReadonlyMap<ChatMessage['content'][number], MessageContentAnnotation>;
  onRefreshMediaUrl?: (id: string) => Promise<string | undefined>;
}) => <div data-testid="transcript" data-focused-message={focusedMessageId} data-highlight={highlightFocusedMessage}>{messages.map((message, index) => <Fragment key={message.id}>
  {runStatusAnchors(messages, history, item => item.content.length > 0).rows.get(index)
    && <RunStatusRow run={runStatusAnchors(messages, history, item => item.content.length > 0).rows.get(index)!} />}
  {beforeMessage(message, index)}<div className="message-container">{messageHeader?.(message, index)}{message.content.map((item, itemIndex) => {
    const annotation = messageContentAnnotations(message, index).get(item);
    return <Fragment key={itemIndex}>{annotation?.before}<p>{item.type === 'tool_invocation' ? item.functionName : 'text' in item ? item.text : ''}</p>{annotation?.after}</Fragment>;
  })}</div>
  {message.content.filter(item => 'mediaId' in item).map((_item, mediaIndex) => <button key={mediaIndex} onClick={() => void onRefreshMediaUrl?.('original-media')}>Refresh original media</button>)}
</Fragment>)}</div> }));

const run = (id: string, createdAt: string): RunDto => ({ id, conversationId: 'child', subagentId: 'worker',
  parentRunId: `parent-${id}`, triggerMessageId: `request-${id}`, resultMessageId: `result-${id}`, status: 'completed', createdAt,
  completedAt: createdAt.replace(':00:00', ':05:00') });
const runs = [run('first', '2026-10-23T10:00:00Z'), run('second', '2026-10-23T11:00:00Z')];
const messages: ChatMessage[] = runs.flatMap(item => [
  { id: item.triggerMessageId!, conversationId: 'child', role: 'user', timestamp: item.createdAt, content: [{ type: 'text' as const, text: `Instructions for ${item.id}` }] },
  { id: item.resultMessageId!, conversationId: 'child', role: 'assistant', timestamp: item.completedAt, content: [{ type: 'text' as const, text: `Result for ${item.id}` }] },
]);
const report: SubagentReportDto = { id: 'update', subagentId: 'worker', childRunId: 'first', parentRunId: 'parent-first', sequence: 3,
  message: 'Checking the original assignment', createdAt: '2026-10-23T10:02:00Z' };
const props = { conversationId: 'child', runs, messages, reports: [] };

describe('Subagent continuous chat', () => {
  it('opens a newest-first assignment index and a focused transcript, then returns to the original instruction in all activity', async () => {
    render(<SubagentActivityTimeline {...props} reports={[report]} />);
    expect(screen.getByRole('button', { name: 'All activity' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Assignments 2' }));
    expect(screen.queryByTestId('transcript')).not.toBeInTheDocument();
    const entries = screen.getAllByRole('listitem');
    expect(entries[0]).toHaveTextContent('Instructions for second');
    expect(entries[0]).toHaveTextContent('Result for second');
    expect(entries[1]).toHaveTextContent('Instructions for first');
    await userEvent.click(screen.getByRole('button', { name: /Instructions for first.*View activity/ }));
    expect(screen.getByRole('heading', { name: 'Assignment activity' })).toBeVisible();
    expect(screen.getByText('Result for first')).toBeVisible();
    expect(screen.getByText(report.message)).toBeVisible();
    expect(screen.queryByText('Result for second')).not.toBeInTheDocument();
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-focused-message', 'request-first');
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-highlight', 'true');
    await userEvent.click(screen.getByRole('button', { name: '← Back to all activity' }));
    expect(screen.getByRole('heading', { name: 'Activity' })).toBeVisible();
    expect(screen.getByText('Result for second')).toBeVisible();
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-focused-message', 'request-first');
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-highlight', 'false');
  });

  it('does not highlight again or change the restored instruction when the All activity tab is clicked', async () => {
    render(<SubagentActivityTimeline {...props} />);
    await userEvent.click(screen.getByRole('button', { name: 'Assignments 2' }));
    await userEvent.click(screen.getByRole('button', { name: /Instructions for first.*View activity/ }));
    await userEvent.click(screen.getByRole('button', { name: 'All activity' }));
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-focused-message', 'request-first');
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-highlight', 'false');
    await userEvent.click(screen.getByRole('button', { name: 'All activity' }));
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-focused-message', 'request-first');
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-highlight', 'false');
  });

  it('keeps a manually selected assignment during polling and resets to all activity for a new message launcher', async () => {
    const view = render(<SubagentActivityTimeline {...props} focusedParentRunId="parent-first" />);
    await userEvent.click(screen.getByRole('button', { name: 'Assignments 2' }));
    await userEvent.click(screen.getByRole('button', { name: /Instructions for second.*View activity/ }));
    view.rerender(<SubagentActivityTimeline {...props} runs={[...runs]} focusedParentRunId="parent-first" />);
    expect(screen.queryByText('Result for first')).not.toBeInTheDocument();
    expect(screen.getByText('Result for second')).toBeVisible();
    view.rerender(<SubagentActivityTimeline {...props} focusedParentRunId="parent-second" />);
    expect(screen.getByRole('heading', { name: 'Activity' })).toBeVisible();
    expect(screen.getByText('Result for first')).toBeVisible();
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-focused-message', 'request-second');
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-highlight', 'true');
  });

  it('preserves selected message order, tools and exact report ownership without borrowing unassigned or foreign messages', () => {
    const tool = { type: 'tool_invocation' as const, toolInvocationId: 'call', toolId: 'workspace', functionName: 'workspace_execute', status: 'completed' as const };
    const owned: ChatMessage = { id: 'work', role: 'assistant', runId: 'first', content: [tool] };
    const source: ChatMessage[] = [messages[0], owned, { id: 'unknown', role: 'assistant', content: [{ type: 'text', text: 'Unattributed history' }] },
      { ...owned, id: 'foreign', conversationId: 'foreign' }, ...messages.slice(1)];
    const reports = [report, { ...report, id: 'wrong-parent', parentRunId: 'other' }, { ...report, id: 'wrong-worker', subagentId: 'other' },
      { ...report, id: 'wrong-run', childRunId: 'second' }];
    const selected = assignmentActivity(runs[0], source, reports);
    expect(selected.messages).toEqual([messages[0], owned, messages[1]]);
    expect(selected.messages[1].content[0]).toBe(tool);
    expect(selected.reports).toEqual([report]);
    expect(source).toHaveLength(7);
  });

  it('retains unavailable assignments honestly and excludes another worker from the index', async () => {
    const missing = { ...runs[0], triggerMessageId: 'missing', resultMessageId: 'missing' };
    const view = render(<SubagentActivityTimeline {...props} subagentId="worker" runs={[missing, { ...runs[1], subagentId: 'foreign' }]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Assignments 1' }));
    await userEvent.click(screen.getByRole('button', { name: /Instruction unavailable.*View activity/ }));
    expect(screen.queryByText('Result for second')).not.toBeInTheDocument();
    expect(screen.getByText('Result content unavailable.')).toBeVisible();
    expect(screen.getByTestId('transcript')).not.toHaveAttribute('data-focused-message');
    view.rerender(<SubagentActivityTimeline {...props} subagentId="worker" runs={[]} />);
    expect(screen.getByRole('status')).toHaveTextContent('This assignment is no longer available');
    await userEvent.click(screen.getByRole('button', { name: '← Back to all activity' }));
    expect(screen.getByText('Result for second')).toBeVisible();
  });

  it('shows queued, running, cancelled, failed and media-only outcomes without inventing result text', () => {
    expect(assignmentOutcome({ ...runs[0], status: 'queued', resultMessageId: null }, messages)).toBe('Waiting to start.');
    expect(assignmentOutcome({ ...runs[0], status: 'running', resultMessageId: null }, messages)).toContain('when the work finishes');
    expect(assignmentOutcome({ ...runs[0], status: 'cancelled', resultMessageId: null }, messages)).toContain('Stopped');
    expect(assignmentOutcome({ ...runs[0], status: 'failed', resultMessageId: null, errorMessage: 'Permission denied' }, messages)).toBe('Permission denied');
    expect(assignmentOutcome(runs[0], [{ ...messages[1], content: [{ type: 'image', url: '/result.png' }] }])).toBe('Result includes media or tool output.');
  });

  it('shows one normal-chat Run status above assistant activity, with normal progress and no assignment headings or dropdown', () => {
    const { container } = render(<SubagentActivityTimeline {...props} runs={[...runs, runs[0]]} reports={[report, report]} />);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getAllByRole('group', { name: 'Run status' })).toHaveLength(2);
    expect(screen.getAllByRole('heading')).toHaveLength(1);
    for (const text of ['Instructions for first', 'Result for first', 'Instructions for second', 'Result for second', report.message]) {
      expect(screen.getAllByText(text)).toHaveLength(1);
      expect(screen.getByText(text)).toBeVisible();
    }
    const text = container.textContent!;
    expect(text.indexOf('Instructions for first')).toBeLessThan(text.indexOf(report.message));
    expect(text.indexOf(report.message)).toBeLessThan(text.indexOf('Result for first'));
    const endings = screen.getAllByRole('group', { name: 'Run status' });
    expect(endings).toHaveLength(2);
    expect(endings[0]).toHaveTextContent(/Completed.*5m 00s/);
    expect(endings[0].compareDocumentPosition(screen.getByText('Result for first')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(endings[0].compareDocumentPosition(screen.getByText(report.message)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(report.message).closest('.message')).toHaveClass('assistant');
    expect(screen.queryByText('Worker update')).not.toBeInTheDocument();
  });

  it('targets only the exact instruction after delayed history arrives, without filtering other messages', () => {
    const view = render(<SubagentActivityTimeline {...props} runs={[]} focusedParentRunId="parent-first" />);
    view.rerender(<SubagentActivityTimeline {...props} focusedParentRunId="parent-first" />);
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-focused-message', 'request-first');
    view.rerender(<SubagentActivityTimeline {...props} runs={[...runs]} focusedParentRunId="parent-second" />);
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-focused-message', 'request-second');
    expect(screen.getByText('Result for first')).toBeVisible();
    expect(screen.getByText('Result for second')).toBeVisible();
  });

  it('defaults to the latest message but never substitutes it for an unavailable or foreign instruction', () => {
    const view = render(<SubagentActivityTimeline {...props} />);
    expect(screen.getByTestId('transcript')).toHaveAttribute('data-focused-message', 'result-second');
    view.rerender(<SubagentActivityTimeline {...props} focusedParentRunId="missing" />);
    expect(screen.getByText(/instruction for this message is unavailable/)).toBeVisible();
    expect(screen.getByTestId('transcript')).not.toHaveAttribute('data-focused-message');
    view.rerender(<SubagentActivityTimeline {...props} messages={[{ ...messages[0], conversationId: 'foreign' }, messages[1]]} focusedParentRunId="parent-first" />);
    expect(screen.getByTestId('transcript')).not.toHaveAttribute('data-focused-message');
    expect(screen.queryByText('Instructions for first')).not.toBeInTheDocument();
    for (const mismatch of [{ conversationId: 'foreign' }, { runId: 'other' }, { role: 'user' }]) {
      expect(assignmentMessage(runs[0], [{ ...messages[1], ...mismatch }], 'result')).toBeUndefined();
    }
  });

  it('keeps failed/cancelled outcomes and partial messages, and never completes a running job', () => {
    const failed = { ...runs[0], status: 'failed' as const, resultMessageId: null, errorMessage: 'Permission denied', statusDetail: 'waiting_for_approval' };
    const cancelled = { ...runs[1], status: 'cancelled' as const };
    const running = { ...runs[1], id: 'running', status: 'running' as const, resultMessageId: null };
    const { container } = render(<SubagentActivityTimeline {...props} runs={[failed, cancelled, running]} />);
    expect(screen.getAllByRole('status')).toHaveLength(2);
    expect(screen.getByText('Failed · 5m')).toBeVisible();
    expect(screen.getByText('Cancelled')).toBeVisible();
    expect(screen.getByText('Permission denied')).toBeVisible();
    expect(container.textContent!.indexOf('Result for first')).toBeLessThan(container.textContent!.indexOf('Failed · 5m'));
  });

  it('marks missing results honestly and retains unmatched activity without assigning a newer answer', () => {
    const missing = { ...runs[0], resultMessageId: 'missing', triggerMessageId: 'missing-request' };
    render(<SubagentActivityTimeline {...props} runs={[missing]} />);
    expect(screen.getByText('Earlier work: Completed · 5m')).toBeVisible();
    expect(screen.getByText('Result content unavailable.')).toBeVisible();
    expect(screen.getByText('Result for second')).toBeVisible();
  });

  it('preserves saved order and places undated progress before its own answer, while retaining unknown reports', () => {
    const undated = messages.map(message => ({ ...message, timestamp: undefined }));
    const unknown = { ...report, id: 'unknown', childRunId: 'absent' };
    const result = subagentTimeline(runs, undated, [report, unknown]);
    expect(result.slots[1]).toEqual([{ kind: 'report', report }]);
    expect(result.slots[4].filter(entry => entry.kind === 'report')).toEqual([{ kind: 'report', report: unknown }]);
    expect(undated.map(message => message.id)).toEqual(messages.map(message => message.id));
  });

  it('retains media delivery in the one transcript without adding historical action buttons', async () => {
    const refresh = vi.fn().mockResolvedValue('/recovered.png');
    const media = { ...messages[1], content: [{ type: 'image', url: '/original.png', mediaId: 'original-media' }] } as ChatMessage;
    render(<SubagentActivityTimeline {...props} messages={[messages[0], media]} runs={[runs[0]]} onRefreshMediaUrl={refresh} />);
    await userEvent.click(screen.getByRole('button', { name: 'Refresh original media' }));
    expect(refresh).toHaveBeenCalledWith('original-media');
    expect(screen.queryByRole('button', { name: /Stop|Approve|Follow up/ })).not.toBeInTheDocument();
  });

  it('retains every canonical tool call alongside normal progress, including reports already delivered to the parent', () => {
    const tool = { type: 'tool_invocation' as const, toolInvocationId: 'report-call', toolId: 'subagents', functionName: 'subagent_report',
      status: 'completed' as const, displayResult: { value: report } };
    const calls: ChatMessage = { id: 'calls', conversationId: 'child', runId: 'first', role: 'assistant', content: [tool,
      { ...tool, toolInvocationId: 'workspace-call', functionName: 'workspace_execute' }] };
    const source = [messages[0], calls, ...messages.slice(1)];
    render(<SubagentActivityTimeline {...props} messages={source} reports={[report]} />);
    expect(screen.getByText('subagent_report')).toBeVisible();
    expect(screen.getByText('workspace_execute')).toBeVisible();
    expect(screen.getAllByText(report.message)).toHaveLength(1);
    expect(screen.getByText('Result for first')).toBeVisible();
    expect(calls.content).toEqual([tool, { ...tool, toolInvocationId: 'workspace-call', functionName: 'workspace_execute' }]);
  });

  it('anchors progress after its exact report tool while one Run status precedes all assistant activity in the saved message', () => {
    const tool = { type: 'tool_invocation' as const, toolInvocationId: 'report-call', toolId: 'subagents', functionName: 'subagent_report',
      status: 'completed' as const, displayResult: { value: report } };
    const result: ChatMessage = { ...messages[1], runId: 'first', content: [
      { type: 'intermediate_text', text: 'I will inspect the credentials.' }, tool,
      { type: 'tool_invocation', toolInvocationId: 'verify', toolId: 'credentials', functionName: 'verify_credentials', status: 'completed' },
      { type: 'text', text: 'The verified final answer' },
    ] };
    const original = structuredClone(result);
    const { container } = render(<SubagentActivityTimeline {...props} runs={[runs[0]]} messages={[messages[0], result]} reports={[report]} />);
    const text = container.textContent!;
    const sequence = ['Instructions for first', 'Completed', 'I will inspect the credentials.', 'subagent_report', report.message,
      'verify_credentials', 'The verified final answer'];
    for (let index = 1; index < sequence.length; index++) expect(text.indexOf(sequence[index - 1])).toBeLessThan(text.indexOf(sequence[index]));
    expect(result).toEqual(original);
    expect(screen.getAllByText(report.message)).toHaveLength(1);
    expect(screen.getAllByRole('group', { name: 'Run status' })).toHaveLength(1);
  });

  it('does not reorder canonical messages by timestamps or attach a report to a foreign tool call', () => {
    const tool = { type: 'tool_invocation' as const, toolInvocationId: 'foreign-call', toolId: 'subagents', functionName: 'subagent_report', status: 'completed' as const,
      displayResult: { value: { ...report, parentRunId: 'wrong-parent' } } };
    const result: ChatMessage = { ...messages[1], timestamp: '2000-01-01', content: [tool, { type: 'text', text: 'Original final answer' }] };
    const transcript = [messages[0], result];
    const timeline = subagentTimeline([runs[0]], transcript, [report]);
    expect(timeline.content.get(tool)?.after.some(entry => entry.kind === 'report')).not.toBe(true);
    const { container } = render(<SubagentActivityTimeline {...props} runs={[runs[0]]} messages={transcript} reports={[report]} />);
    expect(container.textContent!.indexOf('Instructions for first')).toBeLessThan(container.textContent!.indexOf('Original final answer'));
    expect(transcript[1]).toBe(result);
  });

  it('keeps tool-only result progress in place while normal Run status reflects running work honestly', () => {
    const tool = { type: 'tool_invocation' as const, toolInvocationId: 'report-call', toolId: 'subagents', functionName: 'subagent_report',
      status: 'completed' as const, displayResult: { value: report } };
    const result: ChatMessage = { ...messages[1], content: [tool] };
    const terminal = subagentTimeline([runs[0]], [messages[0], result], [report]);
    expect(terminal.content.get(tool)?.after.map(entry => entry.kind)).toEqual(['report']);
    const active = subagentTimeline([{ ...runs[0], status: 'running' }], [messages[0], result], [report]);
    expect(active.content.get(tool)?.after.map(entry => entry.kind)).toEqual(['report']);
    render(<SubagentActivityTimeline {...props} runs={[{ ...runs[0], status: 'running' }]} messages={[messages[0], result]} reports={[report]} />);
    expect(screen.getByText('Running')).toBeVisible();
    expect(screen.queryByText('Completed')).not.toBeInTheDocument();
  });

  it('selects the newest canonical worker once regardless of observation order', () => {
    const previous = { id: 'worker', conversationId: 'child', revision: 1, name: 'Reviewer' } as SubagentDto;
    const current = { ...previous, revision: 2, name: undefined };
    expect(uniqueSubagents([current, previous])).toEqual([{ ...current, name: 'Reviewer' }]);
    expect(uniqueSubagents([previous, current])).toEqual([{ ...current, name: 'Reviewer' }]);
  });
});
