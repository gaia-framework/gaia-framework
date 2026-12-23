import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ConversationInspector from './ConversationInspector';

const service = vi.hoisted(() => ({ getConversationInspection: vi.fn(), getRunInspection: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ runChatService: service }) }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));

const usage = { reservations: 1, missingTokenReports: 1, unpriced: 0, reportedCostMicroUnits: 0 };
const turn = {
  runId: 'recent', createdAt: '2026-12-19T00:00:00Z', completedAt: '2026-12-19T00:00:02Z',
  model: 'test/primary', usage, status: 'completed', historyMessages: 3, inputContextTokens: 42, toolCalls: 1,
  versions: { tools: '0000000000000001' },
};
const page = {
  conversationId: 'chat', turns: [turn, { ...turn, runId: 'second', model: 'test/other',
    versions: { tools: '0000000000000002' } }],
  usage, childUsage: usage, models: [{ usage }], toolCalls: 1, childRuns: 1, modelSwitches: 1,
  partial: true, nextBefore: 'second',
};

describe('Conversation inspector', () => {
  beforeEach(() => vi.resetAllMocks());

  it('marks only team turns and links to their run', async () => {
    const team = { tasks: 3, accepted: 2, attempts: 4, status: 'partial' };
    service.getConversationInspection.mockResolvedValue({ ...page, turns: [{ ...turn, team }, page.turns[1]] });
    service.getRunInspection.mockResolvedValue({ ...turn, context: {}, gaps: [], timeline: [] });
    render(<ConversationInspector conversationId="chat" onClose={vi.fn()} />);

    fireEvent.click(await screen.findByText(/Agent team · partial · 2\/3 accepted · 4 attempts/));
    expect(service.getRunInspection).toHaveBeenCalledWith(turn.runId, expect.any(AbortSignal));
  });

  it('scopes totals and gaps to the current page and restores the comparison when returning from a run', async () => {
    service.getConversationInspection.mockResolvedValueOnce(page)
      .mockResolvedValueOnce({ ...page, turns: [], nextBefore: undefined }).mockResolvedValueOnce(page);
    service.getRunInspection.mockResolvedValue({ ...turn, context: {}, gaps: [], timeline: [] });
    render(<ConversationInspector conversationId="chat" onClose={vi.fn()} />);

    expect(await screen.findByText('Changed tools')).toBeInTheDocument();
    expect(screen.getByText(/Totals cover the turns/)).toBeInTheDocument();
    expect(screen.getByText(/Totals may be incomplete/)).toBeInTheDocument();
    expect(screen.getAllByText(/42 context tokens/)).toHaveLength(2);
    expect(screen.getAllByText(/0 reported/)).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Elapsed' }));
    fireEvent.click(screen.getByRole('button', { name: /test\/primary/ }));
    expect(await screen.findByText('Configuration versions')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to conversation' }));
    expect(screen.getByRole('button', { name: 'Elapsed' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Older turns' }));
    expect(await screen.findByText(/No retained runs/)).toBeInTheDocument();
    expect(service.getConversationInspection).toHaveBeenLastCalledWith('chat', 'second', expect.any(AbortSignal));
    fireEvent.click(screen.getByRole('button', { name: 'Newer turns' }));
    expect(await screen.findByText('Changed tools')).toBeInTheDocument();
  });

  it('aborts stale requests and supports retry without showing provider errors', async () => {
    service.getConversationInspection.mockRejectedValueOnce(new Error('private')).mockResolvedValueOnce(page);
    const view = render(<ConversationInspector conversationId="chat" onClose={vi.fn()} />);
    expect(await screen.findByRole('alert')).not.toHaveTextContent('private');
    const signal = service.getConversationInspection.mock.calls[0][2] as AbortSignal;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(signal.aborted).toBe(true));
    expect(await screen.findByText('Changed tools')).toBeInTheDocument();
    view.unmount();
    expect(service.getConversationInspection.mock.calls[1][2].aborted).toBe(true);
  });
});
