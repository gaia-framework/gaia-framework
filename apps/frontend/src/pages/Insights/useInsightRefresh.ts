import { UserEventsContext } from '../../contexts/UserEventsContext';
import { useContext, useCallback, useEffect, useRef, useState } from 'react';

// Only a refetch hint crosses tabs. Each tab authenticates and resolves its
// own destination again. No evidence or item identifiers are broadcast.
export function useInsightRefresh(owner: string | undefined, settings: boolean) {
  const [update, setUpdate] = useState(0);
  const channel = useRef<BroadcastChannel | null>(null);
  const reload = useCallback(() => setUpdate((previous) => previous + 1), []);
  const changed = useCallback((preferencesChanged = settings) => {
    reload();
    channel.current?.postMessage(preferencesChanged ? 'preferences' : 'items');
  }, [reload, settings]);

  const events = useContext(UserEventsContext);
  useEffect(() => {
    if (!events || !owner) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = events.subscribe((event) => {
      if (event.type !== 'insight.changed' || event.userId !== owner) return;
      if (settings && (!('reason' in event.payload) || event.payload.reason !== 'preferences')) return;
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        reload();
      }, 150);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [events, owner, reload, settings]);

  useEffect(() => {
    if (!owner || typeof BroadcastChannel === 'undefined') return;
    const bus = new BroadcastChannel('gaia.insights.' + owner);
    channel.current = bus;
    bus.onmessage = ({ data }) => {
      if (data === 'preferences' || (data === 'items' && !settings)) reload();
    };
    return () => {
      channel.current = null;
      bus.close();
    };
  }, [owner, reload, settings]);

  useEffect(() => {
    const visible = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', visible);
    const timer = settings ? undefined : setInterval(visible, 45000);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', visible);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [reload, settings]);

  return { changed, reload, update };
}
