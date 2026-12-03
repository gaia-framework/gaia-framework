import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunDto } from '@gaia-framework/browser-sdk';
import MessageList from './MessageList';
import { useSubagentParentRuns } from '../../../hooks/useSubagentParentRuns';

const { listParentRuns, services } = vi.hoisted(() => {
  const listParentRuns = vi.fn();
  return { listParentRuns, services: { subagentsService: { listParentRuns } } };
});
vi.mock('../../../hooks/useServices', () => ({ useServices: () => services }));
vi.mock('../Subagents/SubagentsPanel', () => ({ SubagentsPanel: ({ parentRunId, navigation, onNavigate }: {
  parentRunId: string;
  navigation?: { expanded: boolean; selected: string | null };
  onNavigate?: (navigation: { expanded: boolean; selected: string | null }) => void;
}) => <div>
  <div data-testid="worker-launcher" data-controlled={navigation !== undefined}>{parentRunId}</div>
  <button onClick={() => onNavigate?.({ expanded: true, selected: 'worker' })}>Inspect {parentRunId}</button>
  {navigation?.expanded && <p>Selected {parentRunId}: {navigation.selected}</p>}
</div> }));
vi.mock('./Message', () => ({ default: ({ activity }: { activity?: React.ReactNode }) => <div>
  <p>Saved answer</p>{activity}
</div> }));

const savedMessages = [{ id: 'saved-answer', role: 'assistant' as const, content: [{ type: 'text' as const, text: '391 and 133' }] }];
const parent = { id: 'parent', conversationId: 'chat', resultMessageId: 'saved-answer', status: 'completed' } as RunDto;
const History = () => {
  const { parentRuns } = useSubagentParentRuns('chat');
  return <MessageList conversationId="chat" showSubagents messages={savedMessages} subagentParentRuns={parentRuns} />;
};

describe('Subagent history recovery', () => {
  beforeEach(() => { listParentRuns.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });

  it('keeps the selected task inspector when durable Run duration presentation changes', () => {
    const completed = { ...parent, createdAt: '2026-10-23T12:00:00Z', completedAt: '2026-10-23T12:00:24Z' };
    const props = { conversationId: 'chat', showSubagents: true, messages: savedMessages,
      subagentParentRuns: [completed], runs: [completed] };
    const view = render(<MessageList {...props} />);
    expect(screen.getAllByRole('group', { name: 'Run status' })).toHaveLength(1);
    expect(screen.getByText('24s')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Inspect parent' }));
    expect(screen.getByText('Selected parent: worker')).toBeVisible();

    view.rerender(<MessageList {...props} showRunStatusAndDuration={false} />);
    expect(screen.queryByRole('group', { name: 'Run status' })).not.toBeInTheDocument();
    expect(screen.getAllByTestId('worker-launcher')).toHaveLength(1);
    expect(screen.getByText('Selected parent: worker')).toBeVisible();
  });

  it('bounds fast report invalidations but immediately reads canonical foreground history advances', async () => {
    vi.useFakeTimers();
    listParentRuns.mockResolvedValue([parent]);
    const view = renderHook(({ sequence }) => useSubagentParentRuns('chat', undefined, sequence),
      { initialProps: { sequence: 1 } });
    await act(async () => {});
    const signal = listParentRuns.mock.calls[0][1] as AbortSignal;
    for (let index = 0; index < 60; index++) {
      await act(async () => {
        window.dispatchEvent(new Event('gaia:subagent-activity'));
        await vi.advanceTimersByTimeAsync(100);
      });
    }
    expect(listParentRuns).toHaveBeenCalledTimes(2);
    view.rerender({ sequence: 2 });
    await act(async () => {});
    expect(listParentRuns).toHaveBeenCalledTimes(3);
    expect(signal.aborted).toBe(true);
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(listParentRuns).toHaveBeenCalledTimes(3);
  });

  it('adds an externally completed task launcher when canonical foreground history advances without a focus change', async () => {
    const external = { id: 'external-parent', conversationId: 'chat', resultMessageId: 'external-answer', status: 'completed' } as RunDto;
    listParentRuns.mockResolvedValueOnce([]).mockResolvedValue([external]);
    const ForegroundHistory = ({ sequence }: { sequence: number }) => {
      const { parentRuns } = useSubagentParentRuns('chat', undefined, sequence);
      return <MessageList conversationId="chat" showSubagents subagentParentRuns={parentRuns} messages={[
        { id: 'external-answer', role: 'assistant', content: [{ type: 'text', text: 'External saved answer without a wire Run ID' }] },
      ]} />;
    };
    const view = render(<ForegroundHistory sequence={1} />);
    await waitFor(() => expect(listParentRuns).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('worker-launcher')).not.toBeInTheDocument();

    view.rerender(<ForegroundHistory sequence={2} />);
    expect(await screen.findByTestId('worker-launcher')).toHaveTextContent('external-parent');
    expect(listParentRuns).toHaveBeenCalledTimes(2);
  });

  it('retains the open inspector when a running parent moves to its saved answer', () => {
    const view = render(<MessageList conversationId="chat" showSubagents activeRunId="parent" messages={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Inspect parent' }));
    expect(screen.getByText('Selected parent: worker')).toBeInTheDocument();

    view.rerender(<MessageList conversationId="chat" showSubagents messages={savedMessages} subagentParentRuns={[parent]} />);
    expect(screen.getByText('Selected parent: worker')).toBeInTheDocument();
    expect(screen.getAllByTestId('worker-launcher')).toHaveLength(1);

    view.rerender(<MessageList conversationId="other" showSubagents messages={savedMessages} subagentParentRuns={[parent]} />);
    expect(screen.queryByText('Selected parent: worker')).not.toBeInTheDocument();
    expect(screen.getByTestId('worker-launcher')).toHaveAttribute('data-controlled', 'true');
  });

  it('anchors the launcher to the last visible assistant message while the next row is empty', () => {
    const next = { id: 'next-answer', role: 'assistant' as const, runId: parent.id, content: [] };
    const view = render(<MessageList showSubagents messages={[...savedMessages, next]} subagentParentRuns={[parent]} />);

    expect(screen.getByTestId('worker-launcher').closest('[data-message-id]')).toHaveAttribute('data-message-id', 'saved-answer');

    const nextAnswer = { ...next, content: [{ type: 'text' as const, text: 'Follow-up result' }] };
    view.rerender(<MessageList showSubagents messages={[...savedMessages, nextAnswer]} subagentParentRuns={[parent]} />);

    expect(screen.getByTestId('worker-launcher').closest('[data-message-id]')).toHaveAttribute('data-message-id', 'next-answer');
  });

  it('keeps only the selected parent inspector open', () => {
    render(<MessageList showSubagents messages={[]} subagentParentRuns={[
      { id: 'one', status: 'failed' } as RunDto, { id: 'two', status: 'failed' } as RunDto,
    ]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Inspect one' }));
    fireEvent.click(screen.getByRole('button', { name: 'Inspect two' }));
    expect(screen.queryByText('Selected one: worker')).not.toBeInTheDocument();
    expect(screen.getByText('Selected two: worker')).toBeInTheDocument();
  });

  it('restores a launcher after a fresh reload when canonical messages have no runId', async () => {
    listParentRuns.mockResolvedValue([parent]);
    const first = render(<History />);
    expect(await screen.findByTestId('worker-launcher')).toHaveTextContent('parent');
    first.unmount();

    render(<History />);

    expect(await screen.findByTestId('worker-launcher')).toHaveTextContent('parent');
    expect(listParentRuns).toHaveBeenCalledTimes(2);
    expect(savedMessages[0]).not.toHaveProperty('runId');
  });

  it('restores the canonical failed-parent reason beside its saved result after reload', () => {
    const failed = { ...parent, status: 'failed' as const, errorCode: 'subagent_budget_exhausted',
      errorMessage: 'This task reached its shared delegation budget.', errorRetryable: false };
    render(<MessageList conversationId="chat" showSubagents messages={savedMessages} subagentParentRuns={[failed]} />);

    expect(screen.getByText('This task reached its shared delegation budget.')).toBeInTheDocument();
    expect(screen.getAllByText('Response not completed')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByText('Saved answer').compareDocumentPosition(screen.getByText('Response not completed'))
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps a live failure notice and retry draft instead of duplicating it from history', () => {
    render(<MessageList conversationId="chat" showSubagents messages={savedMessages}
      subagentParentRuns={[{ ...parent, status: 'failed', errorMessage: 'Older history reason' }]}
      runFailures={[{ runId: 'parent', code: 'ai_execution_failed', message: 'Current failure reason',
        retryable: true, retryDraft: 'Original assignment', createdAt: 1 }]} onRetryRun={vi.fn()} />);

    expect(screen.getAllByText('Response not completed')).toHaveLength(1);
    expect(screen.getByText('Current failure reason')).toBeInTheDocument();
    expect(screen.queryByText('Older history reason')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('does not append unloaded, foreign-conversation or child-inspector failure notices', () => {
    const failed = { ...parent, status: 'failed' as const, errorMessage: 'Historical failure' };
    const view = render(<MessageList conversationId="chat" showSubagents messages={savedMessages}
      subagentParentRuns={[{ ...failed, id: 'unloaded-parent', resultMessageId: 'unloaded-answer' },
        { ...failed, id: 'foreign-parent', conversationId: 'other' }]} />);
    expect(screen.queryByText('Historical failure')).not.toBeInTheDocument();

    view.rerender(<MessageList conversationId="chat" messages={savedMessages} subagentParentRuns={[failed]} />);
    expect(screen.queryByText('Historical failure')).not.toBeInTheDocument();
  });

  it('keeps known and active launchers single and includes parents without a result', () => {
    render(<MessageList showSubagents activeRunId="parent" messages={[{ ...savedMessages[0], runId: 'parent' }]}
      subagentParentRuns={[parent, { id: 'failed-parent', status: 'failed' } as RunDto]} />);

    expect(screen.getAllByTestId('worker-launcher').map(node => node.textContent)).toEqual(['parent', 'failed-parent']);
  });

  it('bounds the no-result fallback and excludes child inspector timelines', () => {
    const runs = Array.from({ length: 25 }, (_, index) => ({ id: `parent-${index}`, status: 'cancelled' } as RunDto));
    const view = render(<MessageList showSubagents messages={[]} subagentParentRuns={runs} />);
    expect(screen.getAllByTestId('worker-launcher')).toHaveLength(20);
    view.rerender(<MessageList messages={savedMessages} subagentParentRuns={runs} />);
    expect(screen.queryByTestId('worker-launcher')).toBeNull();
    expect(listParentRuns).not.toHaveBeenCalled();
  });

  it('ignores a late response after the selected conversation changes', async () => {
    let finishFirst!: (runs: RunDto[]) => void;
    listParentRuns.mockReturnValueOnce(new Promise<RunDto[]>(resolve => { finishFirst = resolve; }))
      .mockResolvedValueOnce([{ id: 'second-parent' }]);
    const view = renderHook(({ conversationId }) => useSubagentParentRuns(conversationId), { initialProps: { conversationId: 'first' } });
    const firstSignal = listParentRuns.mock.calls[0][1] as AbortSignal;
    view.rerender({ conversationId: 'second' });
    await waitFor(() => expect(view.result.current.parentRuns).toEqual([{ id: 'second-parent' }]));
    await act(async () => { finishFirst([parent]); });
    expect(firstSignal.aborted).toBe(true);
    expect(view.result.current.parentRuns).toEqual([{ id: 'second-parent' }]);
  });

  it('requeries on parent settlement even when the preceding history query is in flight', async () => {
    listParentRuns.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce([parent]);
    const view = renderHook(({ activeRunId }: { activeRunId?: string }) => useSubagentParentRuns('chat', activeRunId),
      { initialProps: { activeRunId: 'parent' as string | undefined } });
    const firstSignal = listParentRuns.mock.calls[0][1] as AbortSignal;
    view.rerender({ activeRunId: undefined });
    await waitFor(() => expect(view.result.current.parentRuns).toEqual([parent]));
    expect(firstSignal.aborted).toBe(true);
  });
});
