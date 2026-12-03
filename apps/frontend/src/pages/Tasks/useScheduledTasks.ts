import { useCallback, useEffect, useRef, useState } from 'react';
import type { ScheduledTask, TasksClient } from '@gaia-framework/browser-sdk';

export function useScheduledTasks(service: TasksClient) {
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;

    try {
      const result = await service.list({ signal: controller.signal });
      if (controller.signal.aborted) return;

      setTasks(result);
      setError('');
    } catch (error_) {
      if (!controller.signal.aborted)
        setError(error_ instanceof Error ? error_.message : 'Unable to load tasks.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [service]);

  useEffect(() => {
    void refresh();
    const onFocus = () => {
      void refresh();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 15_000);
    window.addEventListener('focus', onFocus);

    return () => {
      request.current?.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  return { tasks, loading, error, refresh };
}
