import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { CodeClient, CodeSession } from '@gaia-framework/code-preview-client';
import {
  endOf,
  extendWindow,
  pageSize,
  refreshWindow,
  tailOf,
  type Direction,
  type TurnWindow,
} from './turnWindow';

type Move = Direction | number;
type Anchor = { row: HTMLElement; top: number };

function anchorAt(view: HTMLElement): Anchor | undefined {
  const edge = view.getBoundingClientRect().top;
  for (const row of view.querySelectorAll<HTMLElement>('[data-turn]')) {
    const bounds = row.getBoundingClientRect();
    if (bounds.bottom > edge) return { row, top: bounds.top };
  }
}

export function useTurnPages(
  api: CodeClient,
  session: CodeSession | undefined,
  viewport: RefObject<HTMLDivElement | null>,
) {
  const id = session?.id;
  const history = session?.history;
  const start = session?.historyStart ?? 0;
  const tail = useMemo(() => tailOf({ history, historyStart: start }), [history, start]);
  const total = endOf(tail);
  const [range, setRange] = useState<{ id: string; page?: TurnWindow }>();
  const [failed, setFailed] = useState<Move>();
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  const restore = useRef<Anchor | number | undefined>(undefined);
  const cached = range?.id === id ? range?.page : undefined;
  const page = useMemo(() => refreshWindow(cached, tail), [cached, tail]);
  const latest = endOf(page) === total;

  useLayoutEffect(() => {
    setRange(undefined);
    setLoading(false);
    setFailed(undefined);
    return () => {
      request.current?.abort();
      request.current = undefined;
      restore.current = undefined;
    };
  }, [api, id]);

  useLayoutEffect(() => {
    const view = viewport.current;
    const anchor = restore.current;
    if (!view || anchor === undefined) return;
    restore.current = undefined;
    if (typeof anchor === 'number') {
      const row = view.querySelector<HTMLElement>('[data-turn="' + anchor + '"]');
      if (row) view.scrollTop += row.getBoundingClientRect().top - view.getBoundingClientRect().top - 12;
    } else if (anchor.row.isConnected) {
      view.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top;
    }
  }, [viewport, range]);

  async function move(where: Move) {
    if (!id || !history || !total) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setFailed(undefined);
    setLoading(true);
    try {
      const jumping = typeof where === 'number';
      const from = jumping
        ? Math.max(0, Math.min(where - Math.floor(pageSize / 2), total - pageSize))
        : where === 'earlier'
          ? Math.max(0, page.historyStart - pageSize)
          : endOf(page);
      const to = where === 'earlier' ? page.historyStart : Math.min(total, from + pageSize);
      const incoming =
        from >= start
          ? { historyStart: from, history: history.slice(from - start, to - start) }
          : await api.history(id, where === 'earlier' ? { before: to } : { start: from }, { signal });
      if (signal.aborted) return;
      const next = jumping ? incoming : extendWindow(page, incoming, where);
      if (!next.history.length) throw new Error('Empty range');
      const view = viewport.current;
      const anchor = view && !jumping ? anchorAt(view) : undefined;
      if (anchor) {
        // A slow fetch can finish after the reader has scrolled back to the
        // opposite edge. Keep their visible row instead of evicting it.
        const visible = Number(anchor.row.dataset.turn);
        if (visible < next.historyStart || visible >= endOf(next)) return;
      }
      restore.current = jumping ? where : anchor;
      // An explicit jump to Latest also resumes following live turns.
      setRange({ id, page: where === total - 1 ? undefined : next });
    } catch {
      if (!signal.aborted) setFailed(where);
    } finally {
      if (!signal.aborted) {
        request.current = undefined;
        setLoading(false);
      }
    }
  }

  // Install the next window's listener before a restored scroll position can
  // dispatch an event. The previous page must never overwrite a direct jump.
  useLayoutEffect(() => {
    const view = viewport.current;
    if (!view || total <= pageSize || failed !== undefined) return;
    const onScroll = () => {
      if (request.current || !view.clientHeight) return;
      const margin = Math.min(view.clientHeight * 1.5, 1200);
      if (view.scrollTop <= margin && page.historyStart > 0) void move('earlier');
      else if (!latest && view.scrollHeight - view.scrollTop - view.clientHeight <= margin)
        void move('later');
    };
    view.addEventListener('scroll', onScroll, { passive: true });
    return () => view.removeEventListener('scroll', onScroll);
  });

  function follow() {
    request.current?.abort();
    request.current = undefined;
    restore.current = undefined;
    setLoading(false);
    setFailed(undefined);
    setRange(undefined);
  }

  return { page, total, latest, move, failed, loading, follow };
}
