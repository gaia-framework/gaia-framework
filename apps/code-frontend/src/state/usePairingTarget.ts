import { useEffect, useState } from 'react';
import { assistantOrigin } from '@gaia-framework/code-preview-client';

// The deployment owns the destination. Session tokens, entered pairing codes
// and page query parameters must never participate in choosing the popup URL.
export function usePairingTarget(enabled: boolean) {
  const [target, setTarget] = useState<URL>();

  useEffect(() => {
    if (!enabled) {
      setTarget(undefined);
      return;
    }

    const controller = new AbortController();
    void assistantOrigin(import.meta.env.VITE_GAIA_ASSISTANT_ORIGIN, controller.signal).then((origin) => {
      if (!origin || origin === location.origin || controller.signal.aborted) return;
      setTarget(new URL('/code?pair=window', origin));
    });
    return () => controller.abort();
  }, [enabled]);

  return target;
}
