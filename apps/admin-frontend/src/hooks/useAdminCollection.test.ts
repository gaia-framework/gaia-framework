import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useAdminCollection } from './useAdminCollection';

function deferredItems() {
  let resolve!: (items: string[]) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string[]>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function renderOverlappingLoads() {
  const older = deferredItems();
  const newer = deferredItems();
  const fetchItems = vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  const hook = renderHook(() => useAdminCollection<string>(fetchItems, 'Collection unavailable'));
  act(() => { void hook.result.current.refresh(); });
  return { ...hook, older, newer };
}

describe('Admin collection refresh ordering', () => {
  it('keeps loading until the newest response arrives and ignores an earlier result', async () => {
    const { result, older, newer } = renderOverlappingLoads();
    await act(async () => { older.resolve(['old record']); });
    expect(result.current.items).toEqual([]);
    expect(result.current.available).toBe(false);
    expect(result.current.loading).toBe(true);

    await act(async () => { newer.resolve(['new record']); });
    expect(result.current.items).toEqual(['new record']);
    expect(result.current.loading).toBe(false);
  });

  it('does not restore stale records when an older response finishes last', async () => {
    const { result, older, newer } = renderOverlappingLoads();
    await act(async () => { newer.resolve(['new record']); });
    await act(async () => { older.resolve(['old record']); });
    expect(result.current.items).toEqual(['new record']);
    expect(result.current.available).toBe(true);
    expect(result.current.loading).toBe(false);
  });

  it('ignores a superseded failure after the newest request succeeds', async () => {
    const { result, older, newer } = renderOverlappingLoads();
    await act(async () => { newer.resolve(['new record']); });
    await act(async () => { older.reject(new Error('Old request failed')); });
    expect(result.current.items).toEqual(['new record']);
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
  });
});
