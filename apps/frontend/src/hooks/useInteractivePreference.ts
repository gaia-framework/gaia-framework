import { useCallback, useSyncExternalStore } from 'react';
import { config } from '../config/config';
import { useAuth } from './useAuth';

export type InteractiveMode = 'off' | 'on-request' | 'automatic';

const changed = 'gaia:interactive-preference';

export function interactivePreferenceKey(userId?: string): string | undefined {
  if (!userId) return;
  try {
    const url = new URL(config.apiBaseUrl + config.apiBasePath, document.baseURI);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
    return 'gaia.interactive.v1:' + JSON.stringify([url.href, userId]);
  } catch {
    return;
  }
}

function readMode(scope?: string): InteractiveMode {
  if (!scope) return 'off';
  try {
    const saved = localStorage.getItem(scope);
    return saved === 'on-request' || saved === 'automatic' ? saved : 'off';
  } catch {
    return 'off';
  }
}

// The browser only delivers storage events to other tabs. Notify the open
// composer in this tab as well, and always re-read the scoped preference.
function subscribe(notify: () => void) {
  window.addEventListener(changed, notify);
  window.addEventListener('storage', notify);
  return () => {
    window.removeEventListener(changed, notify);
    window.removeEventListener('storage', notify);
  };
}

export function useInteractivePreference() {
  const { authResolved, isLoggedIn, currentUser } = useAuth();
  const scope = interactivePreferenceKey(authResolved && isLoggedIn ? currentUser?.id : undefined);
  const mode = useSyncExternalStore(subscribe, () => readMode(scope));
  const setMode = useCallback((value: InteractiveMode) => {
    if (!scope) return false;
    try {
      if (value === 'off') localStorage.removeItem(scope);
      else localStorage.setItem(scope, value);
      window.dispatchEvent(new Event(changed));
      return true;
    } catch {
      return false;
    }
  }, [scope]);

  return { mode, scope, setMode };
}
