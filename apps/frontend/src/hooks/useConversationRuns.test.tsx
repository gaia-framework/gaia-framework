import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunDto } from '@gaia-framework/browser-sdk';
import type { RunChatService } from '../services/RunChatService';
import type { PendingConversationRun } from '../contexts/RunActivityContext';
import { useConversationRuns } from './useConversationRuns';

const historical: RunDto = { id: 'run', conversationId: 'chat', status: 'completed', createdAt: '2026-10-20T12:00:00Z', completedAt: '2026-10-20T12:00:45Z' };
afterEach(() => vi.useRealTimers());

describe('Conversation Run timing hydration', () => {
  it('retries failed initial history with capped backoff and stops after terminal history recovers', async () => {
    vi.useFakeTimers();
    const listConversationRuns = vi.fn().mockRejectedValue(new Error('Temporarily unavailable'));
    const getConversationRun = vi.fn();
    const service = { listConversationRuns, getConversationRun } as unknown as RunChatService;
    const { result } = renderHook(() => useConversationRuns('chat', service));
    await act(async () => {});
    expect(result.current).toEqual([]);
    for (const [index, delay] of [2000, 4000, 8000, 16_000, 30_000, 30_000].entries()) {
      await act(async () => { vi.advanceTimersByTime(delay - 1); });
      expect(listConversationRuns).toHaveBeenCalledTimes(index + 1);
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(listConversationRuns).toHaveBeenCalledTimes(index + 2);
    }
    listConversationRuns.mockResolvedValue([historical]);
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(result.current).toEqual([historical]);
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(listConversationRuns).toHaveBeenCalledTimes(8);
    expect(getConversationRun).not.toHaveBeenCalled();
  });

  it('cancels a scheduled initial history retry on unmount', async () => {
    vi.useFakeTimers();
    const listConversationRuns = vi.fn().mockRejectedValue(new Error('Temporarily unavailable'));
    const service = { listConversationRuns } as unknown as RunChatService;
    const { unmount } = renderHook(() => useConversationRuns('chat', service));
    await act(async () => {});
    const signal = listConversationRuns.mock.calls[0][1] as AbortSignal;
    unmount();
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(signal.aborted).toBe(true);
    expect(listConversationRuns).toHaveBeenCalledTimes(1);
  });

  it('settles a fast Run even if pending registration clears before its history request resolves', async () => {
    let resolveHistory!: (runs: RunDto[]) => void;
    const listConversationRuns = vi.fn().mockResolvedValueOnce([])
      .mockReturnValueOnce(new Promise<RunDto[]>(resolve => { resolveHistory = resolve; }));
    const getConversationRun = vi.fn().mockResolvedValue(historical);
    const service = { listConversationRuns, getConversationRun } as unknown as RunChatService;
    const pending: PendingConversationRun = { runId: 'run', conversationId: 'chat', createdAt: 'browser-bookkeeping', recoveryState: 'attached' };
    const { result, rerender } = renderHook(({ record }: { record?: PendingConversationRun }) => useConversationRuns('chat', service, record),
      { initialProps: { record: undefined as PendingConversationRun | undefined } });
    await act(async () => {});
    rerender({ record: pending });
    rerender({ record: undefined });
    await act(async () => { resolveHistory([]); });
    expect(result.current).toEqual([historical]);
    expect(listConversationRuns).toHaveBeenCalledTimes(2);
    expect(getConversationRun).toHaveBeenCalledTimes(1);
  });

  it('hydrates persisted historical timestamps once and does not poll a terminal conversation', async () => {
    vi.useFakeTimers();
    const listConversationRuns = vi.fn().mockResolvedValue([historical]);
    const service = { listConversationRuns } as unknown as RunChatService;
    const { result } = renderHook(() => useConversationRuns('chat', service));
    await act(async () => {});
    expect(result.current).toEqual([historical]);
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(listConversationRuns).toHaveBeenCalledTimes(1);
  });

  it('refreshes a running Run through completion and refreshes when connectivity returns', async () => {
    vi.useFakeTimers();
    const listConversationRuns = vi.fn().mockResolvedValueOnce([{ ...historical, status: 'running', completedAt: null }]).mockResolvedValue([historical]);
    const getConversationRun = vi.fn().mockResolvedValue(historical);
    const service = { listConversationRuns, getConversationRun } as unknown as RunChatService;
    const { result } = renderHook(() => useConversationRuns('chat', service));
    await act(async () => {});
    expect(result.current[0].status).toBe('running');
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(result.current).toEqual([historical]);
    await act(async () => { vi.advanceTimersByTime(6000); });
    expect(listConversationRuns).toHaveBeenCalledTimes(1);
    expect(getConversationRun).toHaveBeenCalledTimes(1);
    expect(getConversationRun).toHaveBeenCalledWith('run', expect.any(AbortSignal));
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(listConversationRuns).toHaveBeenCalledTimes(2);
  });

  it('polls only active Run IDs during a long conversation and retains all historical durations', async () => {
    vi.useFakeTimers();
    const history = Array.from({ length: 199 }, (_, index) => ({ ...historical, id: `saved-${index}` }));
    const active = { ...historical, id: 'active', status: 'running' as const, completedAt: null };
    const listConversationRuns = vi.fn().mockResolvedValue([...history, active]);
    const getConversationRun = vi.fn().mockResolvedValue(active);
    const service = { listConversationRuns, getConversationRun } as unknown as RunChatService;
    const { result } = renderHook(() => useConversationRuns('chat', service));
    await act(async () => {});
    for (let poll = 0; poll < 5; poll++) await act(async () => { vi.advanceTimersByTime(2000); });
    expect(listConversationRuns).toHaveBeenCalledTimes(1);
    expect(getConversationRun).toHaveBeenCalledTimes(5);
    expect(getConversationRun.mock.calls.every(([id]) => id === 'active')).toBe(true);
    expect(result.current).toHaveLength(200);
    expect(result.current[0]).toEqual(history[0]);
  });

  it('refreshes known pending Runs individually and hydrates once when a new pending ID is discovered', async () => {
    vi.useFakeTimers();
    const active = { ...historical, status: 'running' as const, completedAt: null };
    const next = { ...active, id: 'next' };
    const listConversationRuns = vi.fn().mockResolvedValueOnce([active]).mockResolvedValue([historical, next]);
    const getConversationRun = vi.fn().mockResolvedValue(historical);
    const service = { listConversationRuns, getConversationRun } as unknown as RunChatService;
    const pending: PendingConversationRun = { runId: 'run', conversationId: 'chat', createdAt: 'browser-bookkeeping', recoveryState: 'attached' };
    const { rerender } = renderHook(({ record }) => useConversationRuns('chat', service, record), { initialProps: { record: pending } });
    await act(async () => {});
    rerender({ record: { ...pending, recoveryState: 'detached' } });
    await act(async () => {});
    expect(listConversationRuns).toHaveBeenCalledTimes(1);
    expect(getConversationRun).toHaveBeenCalledTimes(1);
    rerender({ record: { ...pending, runId: 'next' } });
    await act(async () => {});
    expect(listConversationRuns).toHaveBeenCalledTimes(2);
  });

  it('aborts a stale individual Run refresh when changing conversations', async () => {
    vi.useFakeTimers();
    let resolveOld!: (run: RunDto) => void;
    const listConversationRuns = vi.fn().mockResolvedValueOnce([{ ...historical, status: 'running', completedAt: null }]).mockResolvedValue([]);
    const getConversationRun = vi.fn().mockReturnValue(new Promise<RunDto>(resolve => { resolveOld = resolve; }));
    const service = { listConversationRuns, getConversationRun } as unknown as RunChatService;
    const { result, rerender } = renderHook(({ id }) => useConversationRuns(id, service), { initialProps: { id: 'chat' } });
    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(2000); });
    rerender({ id: 'other' });
    await act(async () => { resolveOld(historical); });
    expect(result.current).toEqual([]);
    expect(getConversationRun.mock.calls[0][1].aborted).toBe(true);
  });

  it('ignores stale hydration responses after changing conversations', async () => {
    let resolveOld!: (runs: RunDto[]) => void;
    const listConversationRuns = vi.fn().mockReturnValueOnce(new Promise<RunDto[]>(resolve => { resolveOld = resolve; })).mockResolvedValue([]);
    const service = { listConversationRuns } as unknown as RunChatService;
    const { result, rerender } = renderHook(({ id }) => useConversationRuns(id, service), { initialProps: { id: 'chat' } });
    rerender({ id: 'other' });
    await act(async () => { resolveOld([historical]); });
    expect(result.current).toEqual([]);
    expect(listConversationRuns.mock.calls[0][1].aborted).toBe(true);
  });
});
