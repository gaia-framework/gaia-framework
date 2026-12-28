import type { CodeSummary } from '@gaia-framework/code-preview-client';

// A tab can remember only a task identifier. It must still appear in the latest
// authorized conversation list before the panel opens or fetches its details.
export function panelSelection(user: string, origin: string) {
  const key = 'gaia.code.selection.' + JSON.stringify([user, origin]);
  return {
    remember(id?: string) {
      try {
        if (id) sessionStorage.setItem(key, id);
        else sessionStorage.removeItem(key);
      } catch {
        // Storage is optional for this convenience.
      }
    },
    restore(rows: CodeSummary[]) {
      try {
        const id = sessionStorage.getItem(key);
        return rows.find((item) => item.id === id && item.origin === origin);
      } catch {
        return undefined;
      }
    },
  };
}
