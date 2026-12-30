import { useEffect, useMemo, useReducer, useState } from 'react';
import type { CodeClient, CodeSummary } from '@gaia-framework/code-preview-client';
import { refreshTaskIndex, updateTaskIndex } from './taskIndex';

const empty: CodeSummary[] = [];

// A slow or failed page of the sidebar must never delay an active task update.
// The selected task continues to use its own stream and short polling timer.
export function useTaskList(
  api: CodeClient,
  scope: string | undefined,
  reload: number,
  selected?: CodeSummary,
) {
  const [order, refreshOrder] = useReducer((value: number) => value + 1, 0);
  const [snapshot, setSnapshot] = useState<{ scope: string; items: CodeSummary[]; order: number }>();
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
      if (scope === undefined || signal.aborted) return;
      // Workbench refreshes immediately on visibilitychange. Keep the timer
      // alive as a fallback if a browser resumes from suspension without it.
      if (document.hidden) {
        timer = window.setTimeout(refresh, 8000);
        return;
      }
      try {
        const incoming = await api.list({ signal });
        if (signal.aborted) return;
        setSnapshot((previous) => {
          const current = previous?.scope === scope ? previous : undefined;
          const items = refreshTaskIndex(current?.items ?? empty, incoming, current?.order !== order);
          if (current?.order === order && current.items === items) return current;
          return { scope, items, order };
        });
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
  }, [api, scope, reload, order]);

  const items = snapshot && snapshot.scope === scope ? snapshot.items : empty;
  const rows = useMemo(() => (selected ? updateTaskIndex(items, selected) : items), [items, selected]);

  useEffect(() => {
    if (!snapshot || rows === items) return;
    setSnapshot((current) => (current === snapshot ? { ...snapshot, items: rows } : current));
  }, [snapshot, items, rows]);

  // Tasks opened by link can arrive before the index. Don't persist them in
  // the index until a successful list response confirms membership.
  const navigation = useMemo(
    () => {
      const loaded = new Set(rows.map(row => row.id));
      const visible = rows.filter(row => !row.parentTaskId || !loaded.has(row.parentTaskId) ||
        row.id === selected?.id || row.question || row.approval || row.state === 'failed' || row.state === 'blocked');
      return selected && !loaded.has(selected.id) ? [selected, ...visible] : visible;
    },
    [rows, selected],
  );

  const loading = scope !== undefined && snapshot?.scope !== scope && !stale;
  return { rows, navigation, stale, loading, refreshOrder };
}
