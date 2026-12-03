import { useCallback, useEffect, useRef, useState } from 'react';
import logger from '../utils/logger';

export function useAdminCollection<T>(fetchItems: () => Promise<T[]>, failureMessage: string, enabled = true) {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestGeneration = useRef(0);

  const refresh = useCallback(async () => {
    const generation = ++requestGeneration.current;
    setLoading(true);
    setError(null);
    try {
      const nextItems = await fetchItems();
      if (generation !== requestGeneration.current) return;
      setItems(nextItems);
      setAvailable(true);
    } catch {
      if (generation !== requestGeneration.current) return;
      setError(failureMessage);
      logger.error('Admin collection request failed');
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  }, [fetchItems, failureMessage]);

  useEffect(() => {
    if (enabled) void refresh();
    return () => { requestGeneration.current += 1; };
  }, [refresh, enabled]);

  return { items, setItems, loading, available, error, refresh };
}
