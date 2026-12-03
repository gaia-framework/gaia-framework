import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useDesktopHover } from './useDesktopHover';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('sends the latest position, bounds slow movements to one in flight, and drops queued positions on handback', async () => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  let finish!: () => void;
  const send = vi.fn(() => new Promise<boolean>(resolve => { finish = () => resolve(true); }));
  const { result, rerender } = renderHook(({ enabled }) => useDesktopHover(enabled, 'workspace', 4, send), { initialProps: { enabled: true } });
  result.current.move({ x: 1, y: 2 });
  result.current.move({ x: 3, y: 4 });
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(send.mock.calls).toEqual([[{ x: 3, y: 4 }]]);
  result.current.move({ x: 5, y: 6 });
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(send).toHaveBeenCalledTimes(1);
  rerender({ enabled: false });
  await act(async () => { finish(); });
  result.current.move({ x: 7, y: 8 });
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(send).toHaveBeenCalledTimes(1);
});

it('drops an unsent hover on pointer exit, window blur and workspace replacement', async () => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const send = vi.fn(async () => true);
  const { result, rerender } = renderHook(({ id }) => useDesktopHover(true, id, 4, send), { initialProps: { id: 'first' } });
  const point = { x: 2, y: 4 };
  result.current.move(point);
  result.current.cancel();
  await act(() => vi.advanceTimersByTimeAsync(250));
  result.current.move(point);
  window.dispatchEvent(new Event('blur'));
  await act(() => vi.advanceTimersByTimeAsync(250));
  result.current.move(point);
  rerender({ id: 'second' });
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(send).not.toHaveBeenCalled();
});

it('skips a repeated confirmed pixel, retries an unconfirmed move and resets on exit', async () => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const { result } = renderHook(() => useDesktopHover(true, 'workspace', 1, send));
  async function move() {
    result.current.move({ x: 5, y: 8 });
    await act(() => vi.advanceTimersByTimeAsync(40));
  }
  await move();
  await move();
  await move();
  expect(send).toHaveBeenCalledTimes(2);
  result.current.cancel();
  await move();
  expect(send).toHaveBeenCalledTimes(3);
});
