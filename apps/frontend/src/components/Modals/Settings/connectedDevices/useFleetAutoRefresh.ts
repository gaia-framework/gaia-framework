import { useEffect, useRef, useState } from 'react';

export const FLEET_REFRESH_INTERVAL_MS = 10_000;

/** Refresh only the visible fleet. A slow request never starts a second poll. */
export function useFleetAutoRefresh(enabled: boolean, paused: boolean, refresh: () => Promise<unknown>) {
  const refreshRef = useRef(refresh);
  const inFlight = useRef(false);
  const [hidden, setHidden] = useState(() => document.visibilityState === 'hidden');

  useEffect(() => { refreshRef.current = refresh; }, [refresh]);

  useEffect(() => {
    const onVisibilityChange = () => setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  useEffect(() => {
    if (!enabled || paused || hidden) return;

    let canceled = false;
    let timer: number;
    const poll = async () => {
      if (!inFlight.current) {
        inFlight.current = true;
        try {
          await refreshRef.current();
        } catch {
          // The caller owns visible error feedback; a failed refresh must not stop polling.
        } finally {
          inFlight.current = false;
        }
      }

      if (!canceled) timer = window.setTimeout(() => void poll(), FLEET_REFRESH_INTERVAL_MS);
    };

    timer = window.setTimeout(() => void poll(), FLEET_REFRESH_INTERVAL_MS);
    return () => {
      canceled = true;
      window.clearTimeout(timer);
    };
  }, [enabled, hidden, paused]);

  return hidden;
}
