import { useEffect } from 'react';

export const canLeaveBriefing = (dirty: boolean) =>
  !dirty || window.confirm('Leave this briefing and discard unsaved edits?');

export function useBriefingEdits(dirty: boolean, onDirtyChange?: (value: boolean) => void) {
  useEffect(() => {
    if (!dirty) return;
    onDirtyChange?.(true);
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    // React Router handles same-tab links without unloading the document.
    const followLink = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute('download')) return;
      if ((link.target && link.target !== '_self') || link.origin !== location.origin) return;
      if (link.pathname === location.pathname && link.search === location.search) return;
      if (!canLeaveBriefing(true)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', followLink, true);
    return () => {
      onDirtyChange?.(false);
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', followLink, true);
    };
  }, [dirty, onDirtyChange]);
}
