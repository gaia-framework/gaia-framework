import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../hooks/useAuth';

export function useProjectListReloadHeight(ready: boolean) {
  const { currentUser } = useAuth();
  const listRef = useRef<HTMLDivElement>(null);
  const storageKey = currentUser && `gaia:sidebar-project-height:${currentUser.id}`;
  const [previousHeight] = useState(() => {
    if (!storageKey) return undefined;

    try {
      const height = Number(sessionStorage.getItem(storageKey));
      return Number.isFinite(height) && height > 0 ? height : undefined;
    } catch {
      return undefined;
    }
  });

  useEffect(() => {
    if (!ready || !storageKey) return;

    const rememberHeight = () => {
      const height = listRef.current?.getBoundingClientRect().height;
      try {
        if (height) sessionStorage.setItem(storageKey, String(height));
        else sessionStorage.removeItem(storageKey);
      } catch {
        // Storage is optional. The sidebar can load directly from the server.
      }
    };

    window.addEventListener('pagehide', rememberHeight);
    return () => window.removeEventListener('pagehide', rememberHeight);
  }, [ready, storageKey]);

  return { listRef, previousHeight };
}
