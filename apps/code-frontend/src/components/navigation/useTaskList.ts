import { useEffect, useMemo, useState } from 'react';
import type { CodeClient, CodeSummary } from '@gaia-framework/code-preview-client';

const empty: CodeSummary[] = [];

// A slow or failed page of the sidebar must never delay an active task update.
// The selected task continues to use its own stream and short polling timer.
export function useTaskList(
  api: CodeClient,
  scope: string | undefined,
  reload: number,
  id: string,
  selected?: CodeSummary,
) {
  const [snapshot, setSnapshot] = useState<{ scope: string; items: CodeSummary[] }>();
  const [stale, setStale] = useState(false);

  useEffect(() => {
    if (scope === undefined) {
      setSnapshot(undefined);
      setStale(false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;

    async function refresh() {
      if (scope === undefined || document.hidden || signal.aborted) return;
      try {
        const items = await api.list({ signal });
        if (signal.aborted) return;
        setSnapshot({ scope, items });
        setStale(false);
        timer = window.setTimeout(refresh, 8000);
      } catch {
        if (signal.aborted) return;
        setStale(true);
        timer = window.setTimeout(refresh, 5000);
      }
    }

    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, scope, reload, id]);

  const rows = snapshot && snapshot.scope === scope ? snapshot.items : empty;
  const navigation = useMemo(() => {
    if (!selected) return rows;
    const index = rows.findIndex((item) => item.id === selected.id);
    if (index === -1) return [selected, ...rows];
    if (rows[index].version >= selected.version) return rows;
    const updated = rows.slice();
    updated[index] = selected;
    return updated;
  }, [rows, selected]);

  return { rows, navigation, stale };
}
