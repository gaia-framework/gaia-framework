import { useCallback, useEffect, useRef, useState } from 'react';
import { messageOf } from './useWorkflowAction';

type Page<T> = { items: T[]; nextCursor: string | null };

export function useWorkflowPages<T extends { id: string }>(
  fetchPage: (cursor: string | undefined, signal: AbortSignal) => Promise<Page<T>>,
) {
  const [items, setItems] = useState<T[]>();
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const lastCursor = useRef<string | undefined>(undefined);
  const load = useCallback(
    async (after?: string) => {
      request.current?.abort();
      const ctrl = new AbortController();
      request.current = ctrl;
      lastCursor.current = after;
      setBusy(true);
      setError('');
      if (!after) {
        setItems(undefined);
        setCursor(null);
      }
      try {
        const page = await fetchPage(after, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setItems((previous) =>
          after
            ? Array.from(new Map([...(previous ?? []), ...page.items].map((item) => [item.id, item])).values())
            : page.items,
        );
        setCursor(page.nextCursor ?? null);
      } catch (cause) {
        if (!ctrl.signal.aborted) setError(messageOf(cause));
      } finally {
        if (!ctrl.signal.aborted) setBusy(false);
      }
    },
    [fetchPage],
  );

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);
  return { items, busy, error, cursor, more: () => cursor && load(cursor), retry: () => load(lastCursor.current) };
}
