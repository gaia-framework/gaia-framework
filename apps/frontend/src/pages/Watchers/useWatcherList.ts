import { useCallback, useEffect, useRef, useState } from 'react';

export function useWatcherList<T>(read: (signal: AbortSignal) => Promise<T[]>) {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<number>();
  const pending = useRef<AbortController | null>(null);
  const mounted = useRef(false);

  const refresh = useCallback(async () => {
    if (!mounted.current) return;

    pending.current?.abort();

    const controller = new AbortController();
    pending.current = controller;

    try {
      const result = await read(controller.signal);

      if (!controller.signal.aborted) {
        setItems(result);
        setError('');
        setStatus(undefined);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Unable to load watcher data.');
        const code = typeof cause === 'object' && cause && 'status' in cause && typeof cause.status === 'number'
          ? cause.status : undefined;
        setStatus(code);
        if (code === 401 || code === 403 || code === 404) setItems([]);
      }
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setLoading(false);
      }
    }
  }, [read]);

  useEffect(() => {
    mounted.current = true;
    void refresh();

    const onFocus = () => void refresh();
    const timer = window.setInterval(() => {
      if (!pending.current && document.visibilityState === 'visible') void refresh();
    }, 15_000);

    window.addEventListener('focus', onFocus);

    return () => {
      mounted.current = false;
      pending.current?.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  return { items, loading, error, status, refresh };
}
