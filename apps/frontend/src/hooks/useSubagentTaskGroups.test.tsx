import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunDto, SubagentDto } from '@gaia-framework/browser-sdk';
import { useSubagentTaskGroups } from './useSubagentTaskGroups';
import { SUBAGENT_ACTIVITY_EVENT } from '../services/SubagentsService';

const { service } = vi.hoisted(() => ({ service: { listSubagents: vi.fn() } }));
vi.mock('./useServices', () => ({ useServices: () => ({ subagentsService: service }) }));

const parent = (id: string, status: RunDto['status'] = 'completed'): RunDto => ({ id, conversationId: 'chat', status });
const retainedWorker = (parentRunId: string): SubagentDto => ({
  id: 'retained', parentRunId, rootRunId: parentRunId, conversationId: 'child-chat', task: 'Retained task',
  state: 'open', currentRunId: null, latestRunId: 'completed-child', latestRunStatus: 'completed',
  revision: 1, createdAt: '2026-10-21T19:00:00Z', updatedAt: '2026-10-21T19:00:00Z',
});

describe('subagent task activity polling at scale', () => {
  beforeEach(() => { vi.useFakeTimers(); service.listSubagents.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });

  it('retains cached workers and pauses authentication retries across ticks, focus and activity events', async () => {
    service.listSubagents.mockResolvedValueOnce([retainedWorker('parent')]).mockRejectedValue(Object.assign(new Error('Unauthorized'), { status: 401 }));
    const view = renderHook(() => useSubagentTaskGroups('chat', [parent('parent', 'running')], undefined, []));
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(view.result.current.groups[0].authenticationRequired).toBe(true);
    expect(view.result.current.groups[0].workers[0].id).toBe('retained');
    const attempts = service.listSubagents.mock.calls.length;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event(SUBAGENT_ACTIVITY_EVENT));
      await vi.advanceTimersByTimeAsync(120000);
    });
    expect(service.listSubagents).toHaveBeenCalledTimes(attempts);
    service.listSubagents.mockResolvedValue([retainedWorker('parent')]);
    await act(async () => { view.result.current.retry(); });
    expect(view.result.current.groups[0].authenticationRequired).not.toBe(true);
    expect(view.result.current.groups[0].workers[0].id).toBe('retained');
  });

  it('does not keep polling a completed parent solely because its idle worker is retained', async () => {
    service.listSubagents.mockResolvedValue([retainedWorker('completed-parent')]);
    const view = renderHook(() => useSubagentTaskGroups('chat', [parent('completed-parent')], undefined, []));
    await act(async () => {});
    expect(view.result.current.groups[0].workers).toHaveLength(1);
    service.listSubagents.mockClear();

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(service.listSubagents).not.toHaveBeenCalled();
  });

  it('discovers a delayed child for a known running parent without a locally active Run', async () => {
    service.listSubagents.mockResolvedValueOnce([]).mockResolvedValue([{
      ...retainedWorker('external-parent'), currentRunId: 'new-child', currentRunStatus: 'running',
    }]);
    const view = renderHook(() => useSubagentTaskGroups('chat', [parent('external-parent', 'running')], undefined, []));
    await act(async () => {});
    expect(view.result.current.groups[0].workers).toEqual([]);

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(view.result.current.groups[0].workers).toHaveLength(1);
  });

  it('bounds fast settled report reads and does not repoll old parents sharing the now-busy worker', async () => {
    const history = Array.from({ length: 19 }, (_, index) => parent(`history-${index}`));
    history.push(parent('current-parent', 'running'));
    service.listSubagents.mockResolvedValue([{
      ...retainedWorker('history-0'), currentRunId: 'reused-child', currentRunStatus: 'running',
    }]);
    renderHook(() => useSubagentTaskGroups('chat', history, 'current-parent', []));
    await act(async () => {});
    expect(service.listSubagents).toHaveBeenCalledTimes(20);
    service.listSubagents.mockClear();

    for (let index = 0; index < 20; index++) {
      await act(async () => {
        window.dispatchEvent(new Event(SUBAGENT_ACTIVITY_EVENT));
        await vi.advanceTimersByTimeAsync(100);
      });
    }
    expect(service.listSubagents).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(service.listSubagents).toHaveBeenCalledExactlyOnceWith('current-parent', expect.any(AbortSignal), expect.any(Function));
    for (let index = 0; index < 100; index++) {
      await act(async () => {
        window.dispatchEvent(new Event(SUBAGENT_ACTIVITY_EVENT));
        await vi.advanceTimersByTimeAsync(100);
      });
    }
    expect(service.listSubagents).toHaveBeenCalledTimes(3);
    expect(service.listSubagents.mock.calls.every(([id]) => id === 'current-parent')).toBe(true);
  });

  it('stops polling after a status-only parent transition and cancels scheduled reads on unmount', async () => {
    service.listSubagents.mockResolvedValue([retainedWorker('parent')]);
    const view = renderHook(({ status }) => useSubagentTaskGroups('chat', [parent('parent', status)], undefined, []),
      { initialProps: { status: 'running' as RunDto['status'] } });
    await act(async () => {});
    view.rerender({ status: 'completed' });
    await act(async () => {});
    expect(service.listSubagents).toHaveBeenCalledTimes(2);
    service.listSubagents.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(service.listSubagents).not.toHaveBeenCalled();
    act(() => { window.dispatchEvent(new Event(SUBAGENT_ACTIVITY_EVENT)); });
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(service.listSubagents).not.toHaveBeenCalled();
  });

  it('settles a shared closing worker once and updates its retained history copies', async () => {
    const history = [parent('first'), parent('second')];
    service.listSubagents.mockResolvedValue([{ ...retainedWorker('first'), state: 'closing' }]);
    const view = renderHook(() => useSubagentTaskGroups('chat', history, undefined, []));
    await act(async () => {});
    service.listSubagents.mockClear();
    service.listSubagents.mockResolvedValue([{ ...retainedWorker('first'), state: 'closed' }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(service.listSubagents).toHaveBeenCalledTimes(1);
    expect(view.result.current.groups.every(group => group.workers[0].state === 'closed')).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(service.listSubagents).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('settles an explicitly stopping child once across cancelled parents (covered by active parent=%s)', async covered => {
    const history = [parent('old-one', 'cancelled'), parent('old-two', 'cancelled')];
    if (covered) history.push(parent('current-parent', 'running'));
    const stopping = { ...retainedWorker('old-one'), currentRunId: 'stopping-child', currentRunStatus: 'running' as const,
      currentRunStatusDetail: 'cancelling' as const };
    service.listSubagents.mockResolvedValue([stopping]);
    const view = renderHook(() => useSubagentTaskGroups('chat', history, covered ? 'current-parent' : undefined, []));
    await act(async () => {});
    service.listSubagents.mockClear();
    service.listSubagents.mockResolvedValue([{ ...stopping, revision: stopping.revision + 1,
      currentRunId: null, currentRunStatus: undefined, currentRunStatusDetail: undefined, latestRunStatus: 'cancelled' }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(service.listSubagents).toHaveBeenCalledTimes(1);
    if (covered) expect(service.listSubagents.mock.calls[0][0]).toBe('current-parent');
    expect(view.result.current.groups.every(group => !group.workers[0].currentRunId
      && group.workers[0].latestRunStatus === 'cancelled')).toBe(true);
    if (!covered) {
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(service.listSubagents).toHaveBeenCalledTimes(1);
    }
  });

  it.each(['stale', 'error'] as const)('keeps a fresh reused-worker snapshot when a historical read finishes late with %s', async outcome => {
    const history = [parent('old-parent'), parent('current-parent', 'running')];
    const older = { ...retainedWorker('old-parent'), updatedAt: '2026-10-21T19:00:00Z' };
    const newer = { ...older, currentRunId: 'new-child', currentRunStatus: 'running' as const,
      revision: outcome === 'stale' ? 2 : 1, updatedAt: '2026-10-21T19:01:00Z' };
    service.listSubagents.mockResolvedValue([older]);
    const view = renderHook(() => useSubagentTaskGroups('chat', history, 'current-parent', []));
    await act(async () => {});
    let finishOld!: (workers: SubagentDto[]) => void;
    let failOld!: (error: Error) => void;
    let finishNew!: (workers: SubagentDto[]) => void;
    service.listSubagents.mockImplementation(id => id === 'old-parent'
      ? new Promise<SubagentDto[]>((resolve, reject) => { finishOld = resolve; failOld = reject; })
      : new Promise<SubagentDto[]>(resolve => { finishNew = resolve; }));
    act(() => { window.dispatchEvent(new Event('focus')); });
    await act(async () => { finishNew([newer]); });
    await act(async () => {
      if (outcome === 'error') failOld(new Error('Historical read failed'));
      else finishOld([older]);
    });
    expect(view.result.current.groups.every(group => group.workers[0].currentRunId === 'new-child')).toBe(true);
    expect(view.result.current.groups.find(group => group.run.id === 'current-parent')?.error).toBeUndefined();

    service.listSubagents.mockResolvedValue([older]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(view.result.current.groups.every(group => group.workers[0].currentRunId === 'new-child')).toBe(true);
  });

  it('keeps the newest report activity when worker lifecycle revision has not changed', async () => {
    const older = { ...retainedWorker('current-parent'), latestUpdate: 'Older report', lastActivityAt: '2026-10-21T19:00:00Z' };
    const newer = { ...older, latestUpdate: 'Newer report', lastActivityAt: '2026-10-21T19:01:00Z' };
    service.listSubagents.mockResolvedValueOnce([newer]).mockResolvedValue([older]);
    const view = renderHook(() => useSubagentTaskGroups('chat', [parent('current-parent', 'running')], undefined, []));
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(view.result.current.groups[0].workers[0].latestUpdate).toBe('Newer report');
  });

  it.each([true, false])('prefers successful current-parent approval state when worker version fields tie (local parent=%s)', async locallyActive => {
    const history = [parent('old-parent'), parent('current-parent', 'running')];
    const older = { ...retainedWorker('old-parent'), currentRunId: 'child', currentRunStatus: 'running' as const,
      currentRunStatusDetail: 'waiting_for_approval' as const };
    const newer = { ...older, currentRunStatusDetail: undefined };
    let finishOld!: (workers: SubagentDto[]) => void;
    let finishNew!: (workers: SubagentDto[]) => void;
    service.listSubagents.mockImplementation(id => id === 'old-parent'
      ? new Promise<SubagentDto[]>(resolve => { finishOld = resolve; })
      : new Promise<SubagentDto[]>(resolve => { finishNew = resolve; }));
    const view = renderHook(() => useSubagentTaskGroups('chat', history, locallyActive ? 'current-parent' : undefined, []));
    await act(async () => { finishNew([newer]); });
    await act(async () => { finishOld([older]); });
    expect(view.result.current.groups.every(group => group.workers[0].currentRunStatusDetail === undefined)).toBe(true);
  });

  it('preserves a strictly newer worker version even when read through a historical parent', async () => {
    const older = { ...retainedWorker('old-parent'), currentRunId: 'child', currentRunStatus: 'running' as const };
    const newer = { ...older, revision: older.revision + 1, currentRunId: null, state: 'closed' as const };
    service.listSubagents.mockImplementation(async id => [id === 'old-parent' ? newer : older]);
    const view = renderHook(() => useSubagentTaskGroups('chat', [parent('old-parent'), parent('current-parent', 'running')], 'current-parent', []));
    await act(async () => {});
    expect(view.result.current.groups.every(group => group.workers[0].state === 'closed')).toBe(true);
  });
});
