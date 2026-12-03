import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useActiveSubagentParentRun } from './useActiveSubagentParentRun';
import { SUBAGENT_ACTIVITY_EVENT } from '../services/SubagentsService';

const { service } = vi.hoisted(() => ({ service: { findActiveParentRun: vi.fn() } }));
vi.mock('./useServices', () => ({ useServices: () => ({ subagentsService: service }) }));

const active = { id: 'native-parent', conversationId: 'chat', status: 'running' };
describe('server-verified active subagent parent', () => {
  beforeEach(() => { service.findActiveParentRun.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });

  it('pauses authentication failures without retaining authority and resumes only on explicit retry', async () => {
    vi.useFakeTimers();
    service.findActiveParentRun.mockResolvedValueOnce(active).mockRejectedValue(Object.assign(new Error('Unauthorized'), { status: 401 }));
    const view = renderHook(() => useActiveSubagentParentRun('chat', undefined, true));
    await act(async () => {});
    expect(view.result.current.run).toEqual(active);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(view.result.current.authenticationRequired).toBe(true);
    expect(view.result.current.run).toBeUndefined();
    const attempts = service.findActiveParentRun.mock.calls.length;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event(SUBAGENT_ACTIVITY_EVENT));
      await vi.advanceTimersByTimeAsync(120000);
    });
    expect(service.findActiveParentRun).toHaveBeenCalledTimes(attempts);
    service.findActiveParentRun.mockResolvedValue(active);
    await act(async () => { view.result.current.retry(); });
    expect(view.result.current.run).toEqual(active);
    expect(view.result.current.authenticationRequired).not.toBe(true);
  });

  it('queries only while the inspector is open and discovers tasks without a local pending identity', async () => {
    service.findActiveParentRun.mockResolvedValue(active);
    const view = renderHook(({ enabled }) => useActiveSubagentParentRun('chat', undefined, enabled), { initialProps: { enabled: false } });
    expect(service.findActiveParentRun).not.toHaveBeenCalled();
    view.rerender({ enabled: true });
    await waitFor(() => expect(view.result.current.run).toEqual(active));
    expect(service.findActiveParentRun).toHaveBeenCalledExactlyOnceWith('chat', undefined, expect.any(AbortSignal));
  });

  it('clears authority on refresh failure rather than falling back to the local pending Run', async () => {
    service.findActiveParentRun.mockResolvedValueOnce(active).mockRejectedValue(new Error('Offline'));
    const view = renderHook(() => useActiveSubagentParentRun('chat', 'local-stale', true));
    await waitFor(() => expect(view.result.current.run).toEqual(active));
    act(() => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(view.result.current.error).toContain('Unable to verify'));
    expect(view.result.current.run).toBeUndefined();
  });

  it('aborts and ignores a stale discovery response when switching conversations', async () => {
    let finish: (run: typeof active) => void = () => {};
    service.findActiveParentRun.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue({ ...active, id: 'other-parent', conversationId: 'other' });
    const view = renderHook(({ conversationId }) => useActiveSubagentParentRun(conversationId, undefined, true),
      { initialProps: { conversationId: 'chat' } });
    const signal = service.findActiveParentRun.mock.calls[0][2] as AbortSignal;
    view.rerender({ conversationId: 'other' });
    expect(signal.aborted).toBe(true);
    await waitFor(() => expect(view.result.current.run?.id).toBe('other-parent'));
    await act(async () => { finish(active); });
    expect(view.result.current.run?.id).toBe('other-parent');
  });

  it('polls canonical state and disables an externally completed parent', async () => {
    vi.useFakeTimers();
    service.findActiveParentRun.mockResolvedValueOnce(active).mockResolvedValue(undefined);
    const view = renderHook(() => useActiveSubagentParentRun('chat', undefined, true));
    await act(async () => {});
    expect(view.result.current.run?.id).toBe('native-parent');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(service.findActiveParentRun).toHaveBeenCalledTimes(2);
    expect(view.result.current.run).toBeUndefined();
  });

  it('coalesces activity and polling bursts without aborting a slow lookup or starving its result', async () => {
    vi.useFakeTimers();
    let finishFirst: (run: typeof active) => void = () => {};
    let finishQueued: (run: undefined) => void = () => {};
    service.findActiveParentRun.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { finishQueued = resolve; }));
    const view = renderHook(() => useActiveSubagentParentRun('chat', undefined, true));
    const signal = service.findActiveParentRun.mock.calls[0][2] as AbortSignal;

    await act(async () => {
      for (let index = 0; index < 20; index++) window.dispatchEvent(new Event(SUBAGENT_ACTIVITY_EVENT));
      await vi.advanceTimersByTimeAsync(12_000);
      window.dispatchEvent(new Event('focus'));
    });
    expect(service.findActiveParentRun).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(false);

    await act(async () => { finishFirst(active); });
    expect(view.result.current.run).toEqual(active);
    expect(service.findActiveParentRun).toHaveBeenCalledTimes(2);
    expect(signal.aborted).toBe(false);
    await act(async () => { finishQueued(undefined); });
    expect(view.result.current.run).toBeUndefined();
    expect(service.findActiveParentRun).toHaveBeenCalledTimes(2);

    view.unmount();
    expect(signal.aborted).toBe(true);
  });

  it('bounds settled background lookups while keeping reconnection immediate and cancelling scheduled work', async () => {
    vi.useFakeTimers();
    service.findActiveParentRun.mockResolvedValue(active);
    const view = renderHook(() => useActiveSubagentParentRun('chat', undefined, true));
    await act(async () => {});
    const signal = service.findActiveParentRun.mock.calls[0][2] as AbortSignal;
    for (let index = 0; index < 60; index++) {
      await act(async () => {
        window.dispatchEvent(new Event(SUBAGENT_ACTIVITY_EVENT));
        await vi.advanceTimersByTimeAsync(100);
      });
    }
    expect(service.findActiveParentRun).toHaveBeenCalledTimes(2);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(service.findActiveParentRun).toHaveBeenCalledTimes(3);
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(service.findActiveParentRun).toHaveBeenCalledTimes(3);
  });
});
