import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLEET_REFRESH_INTERVAL_MS, useFleetAutoRefresh } from './useFleetAutoRefresh';

describe('fleet auto-refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });

  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('is opt-in and pauses while hidden or editing', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook(({ enabled, paused }) => useFleetAutoRefresh(enabled, paused, refresh), {
      initialProps: { enabled: false, paused: false },
    });
    await act(() => vi.advanceTimersByTimeAsync(FLEET_REFRESH_INTERVAL_MS));
    expect(refresh).not.toHaveBeenCalled();

    rerender({ enabled: true, paused: false });
    await act(() => vi.advanceTimersByTimeAsync(FLEET_REFRESH_INTERVAL_MS));
    expect(refresh).toHaveBeenCalledTimes(1);

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(() => vi.advanceTimersByTimeAsync(FLEET_REFRESH_INTERVAL_MS * 2));
    expect(refresh).toHaveBeenCalledTimes(1);

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    rerender({ enabled: true, paused: true });
    await act(() => vi.advanceTimersByTimeAsync(FLEET_REFRESH_INTERVAL_MS));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not overlap slow requests, retries errors, and stops on unmount', async () => {
    let finish!: () => void;
    const refresh = vi.fn().mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }))
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const { unmount } = renderHook(() => useFleetAutoRefresh(true, false, refresh));
    await act(() => vi.advanceTimersByTimeAsync(FLEET_REFRESH_INTERVAL_MS * 4));
    expect(refresh).toHaveBeenCalledTimes(1);

    await act(async () => finish());
    await act(() => vi.advanceTimersByTimeAsync(FLEET_REFRESH_INTERVAL_MS * 2));
    expect(refresh).toHaveBeenCalledTimes(3);
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(FLEET_REFRESH_INTERVAL_MS));
    expect(refresh).toHaveBeenCalledTimes(3);
  });
});
