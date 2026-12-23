import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MessageService } from '../../services/MessageService';
import { useConversationWindow } from './useConversationWindow';

const page = (top: number, atLatest = false) => ({
  messages: Array.from({ length: 50 }, (_, index) => ({
    id: 'm' + (top - 49 + index), sequence: top - 49 + index, content: [], role: 'user',
  })),
  latestMessageSequence: 100000,
  atLatest,
  olderCursor: 'before-' + (top - 49),
  newerCursor: atLatest ? null : 'after-' + top,
});

function fixture(getPage: ReturnType<typeof vi.fn>) {
  return {
    service: { getPage } as unknown as MessageService,
    container: { current: null },
    updateLatest: vi.fn(),
    acknowledge: vi.fn(),
  };
}

describe('Transcript navigation', () => {
  it('returns to the live tail without acknowledging an anchored page or a newer unseen summary', async () => {
    const load = vi.fn().mockResolvedValueOnce(page(100000, true)).mockResolvedValueOnce(page(100000, true));
    const options = fixture(load);
    const hook = renderHook((target?: string) => useConversationWindow({ ...options, id: 'one', target }), {
      initialProps: 'm99999' as string | undefined,
    });
    await waitFor(() => expect(hook.result.current.history).toHaveLength(50));
    expect(options.acknowledge).not.toHaveBeenCalled();
    expect(options.updateLatest).not.toHaveBeenCalled();
    hook.rerender(undefined);
    await waitFor(() => expect(options.acknowledge).toHaveBeenCalledWith(100000));
    expect(hook.result.current.history).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('withdraws a revoked citation on foreground without acknowledging the source', async () => {
    const load = vi.fn().mockResolvedValueOnce(page(50000, true))
      .mockRejectedValueOnce({ status: 403 });
    const options = fixture(load);
    const hook = renderHook(() => useConversationWindow({
      ...options, id: 'one', origin: 'handoff', answer: 'reply', target: 'm49999',
    }));
    await waitFor(() => expect(hook.result.current.history).toHaveLength(50));
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(hook.result.current.history).toEqual([]));
    expect(load).toHaveBeenLastCalledWith('one', {
      aroundMessageId: 'm49999', sourceConversationId: 'handoff', answerMessageId: 'reply', limit: 1,
    });
    expect(options.acknowledge).not.toHaveBeenCalled();
    expect(hook.result.current.before).toBeUndefined();
  });

  it('never shows a fallback transcript when the requested citation is absent', async () => {
    const options = fixture(vi.fn().mockResolvedValue(page(100000, true)));
    const hook = renderHook(() => useConversationWindow({
      ...options, id: 'one', origin: 'handoff', answer: 'reply', target: 'm49999',
    }));
    await waitFor(() => expect(hook.result.current.error).toMatch(/unavailable/));
    expect(hook.result.current.history).toEqual([]);
    expect(options.acknowledge).not.toHaveBeenCalled();
  });

  it('ignores late citation responses after a local Fresh change', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof page>>();
    const options = fixture(vi.fn().mockReturnValue(pending.promise));
    const hook = renderHook((fresh: boolean) => useConversationWindow({
      ...options, id: fresh ? undefined : 'one', origin: 'handoff', answer: 'reply', target: 'm49999',
    }), { initialProps: false });
    hook.rerender(true);
    await act(async () => pending.resolve(page(50000, true)));
    expect(hook.result.current.history).toBeUndefined();
    expect(hook.result.current.before).toBeUndefined();
    expect(options.acknowledge).not.toHaveBeenCalled();
  });

  it('leaves legacy deep links to the original transcript reader', () => {
    const load = vi.fn();
    const options = fixture(load);
    const hook = renderHook(() => useConversationWindow({ ...options, target: 'm250' }));
    expect(hook.result.current.history).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it('rechecks visible progress when an unread summary arrives after its page', async () => {
    const options = fixture(vi.fn().mockResolvedValue(page(100000, true)));
    const hook = renderHook((hasUnread: boolean) => useConversationWindow({
      ...options, id: 'one', hasUnread, acknowledge: through => { if (hasUnread) options.acknowledge(through); },
    }), { initialProps: false });
    await waitFor(() => expect(options.updateLatest).toHaveBeenCalled());
    hook.rerender(true);
    await waitFor(() => expect(options.acknowledge).toHaveBeenCalledWith(100000));
  });

  it('drops the old session response even when a replacement uses the same conversation ID', async () => {
    const slow = Promise.withResolvers<ReturnType<typeof page>>();
    const original = fixture(vi.fn().mockReturnValue(slow.promise));
    const next = fixture(vi.fn().mockResolvedValue(page(100000, true)));
    const hook = renderHook(options => useConversationWindow({ ...options, id: 'same' }), { initialProps: original });
    hook.rerender(next);
    await waitFor(() => expect(next.updateLatest).toHaveBeenCalled());
    await act(async () => slow.resolve(page(100000, true)));
    expect(original.updateLatest).not.toHaveBeenCalled();
    expect(original.acknowledge).not.toHaveBeenCalled();
  });

  it('requests a lagging tail only once per revision', async () => {
    const load = vi.fn().mockResolvedValue(page(100000, true));
    const options = fixture(load);
    const hook = renderHook((revision: number) => useConversationWindow({ ...options, id: 'one', revision }), {
      initialProps: 100000,
    });
    await waitFor(() => expect(options.updateLatest).toHaveBeenCalled());
    hook.rerender(100001);
    await waitFor(() => expect(options.updateLatest).toHaveBeenCalledTimes(2));
    hook.rerender(100001);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not replace or acknowledge history when the reader scrolls up during a tail refresh', async () => {
    const update = Promise.withResolvers<ReturnType<typeof page>>();
    const load = vi.fn().mockResolvedValueOnce(page(100000, true)).mockReturnValueOnce(update.promise);
    const options = fixture(load);
    const container = { current: document.createElement('div') };
    Object.defineProperty(container.current, 'scrollHeight', { value: 2000 });
    const hook = renderHook((revision: number) => useConversationWindow({
      ...options, container, id: 'one', revision,
    }), { initialProps: 100000 });
    await waitFor(() => expect(options.updateLatest).toHaveBeenCalled());
    hook.rerender(100001);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    act(() => hook.result.current.onScroll());
    await act(async () => update.resolve({ ...page(100001, true), latestMessageSequence: 100001 }));
    expect(hook.result.current.following).toBe(false);
    expect(hook.result.current.busy).toBe(false);
    expect(options.updateLatest).toHaveBeenCalledTimes(1);
    expect(options.acknowledge).not.toHaveBeenCalledWith(100001);
  });

  it('hides cached rows after access is withdrawn, including while retrying', async () => {
    const load = vi.fn().mockResolvedValueOnce(page(100000, true)).mockRejectedValueOnce({ status: 403 });
    const options = fixture(load);
    const hook = renderHook(() => useConversationWindow({ ...options, id: 'removed' }));
    await waitFor(() => expect(options.updateLatest).toHaveBeenCalled());
    await act(async () => hook.result.current.load('before'));
    expect(hook.result.current.history).toEqual([]);
    expect(hook.result.current.error).toBeTruthy();
    const retry = Promise.withResolvers<ReturnType<typeof page>>();
    load.mockReturnValueOnce(retry.promise);
    act(() => { void hook.result.current.load('initial'); });
    expect(hook.result.current.history).toEqual([]);
    await act(async () => retry.reject({ status: 404 }));
    expect(hook.result.current.history).toEqual([]);
  });

  it('keeps at most three adjacent pages and surfaces a stale boundary for reload', async () => {
    const load = vi.fn().mockResolvedValueOnce(page(100000, true)).mockResolvedValueOnce(page(99950))
      .mockResolvedValueOnce(page(99900)).mockResolvedValueOnce(page(99850)).mockRejectedValueOnce({ status: 409 });
    const options = fixture(load);
    const hook = renderHook(() => useConversationWindow({ ...options, id: 'long' }));
    await waitFor(() => expect(options.updateLatest).toHaveBeenCalled());
    for (let i = 0; i < 3; i++) await act(async () => hook.result.current.load('before'));
    expect(hook.result.current.history).toHaveLength(150);
    expect(hook.result.current.history?.at(-1)?.sequence).toBe(99950);
    await act(async () => hook.result.current.load('after'));
    expect(hook.result.current.error).toMatch(/Reload/);
  });
});
