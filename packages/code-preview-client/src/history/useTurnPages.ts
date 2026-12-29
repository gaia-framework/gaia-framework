import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { CodeClient, CodeSession } from '../CodeClient';
import {
  endOf,
  extendWindow,
  pageSize,
  refreshWindow,
  tailOf,
  type Direction,
  type TurnWindow,
} from './turnWindow';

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
  viewport: RefObject<HTMLElement | null>,
) {
  const id = session?.id;
  const history = session?.history;
  const start = session?.historyStart ?? 0;
  const tail = useMemo(() => tailOf({ history, historyStart: start }), [history, start]);
  const total = endOf(tail);
  const [range, setRange] = useState<{ id: string; page?: TurnWindow }>();
  const [failed, setFailed] = useState<Direction>();
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  const restore = useRef<Anchor | 'latest' | undefined>(undefined);
  const lastTop = useRef<number | undefined>(undefined);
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
      lastTop.current = undefined;
    };
  }, [api, id]);

  useLayoutEffect(() => {
    const view = viewport.current;
    const anchor = restore.current;
    if (!view || anchor === undefined) return;
    restore.current = undefined;
    if (anchor === 'latest') {
      view.scrollTop = view.scrollHeight;
    } else if (anchor.row.isConnected) {
      view.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top;
    }
    // Restoring the anchor can land inside the opposite prefetch zone on
    // dense pages. Don't interpret the resulting scroll event as a reversal.
    lastTop.current = view.scrollTop;
  }, [viewport, range]);

  async function move(where: Direction) {
    if (!id || !history || !total || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setFailed(undefined);
    setLoading(true);
    try {
      const from = where === 'earlier' ? Math.max(0, page.historyStart - pageSize) : endOf(page);
      const to = where === 'earlier' ? page.historyStart : Math.min(total, from + pageSize);
      const position = where === 'earlier' ? { before: to } : { start: from };
      const incoming =
        from >= start
          ? { historyStart: from, history: history.slice(from - start, to - start) }
          : await api.history(id, position, { signal });
      if (signal.aborted) return;
      const next = extendWindow(page, incoming, where);
      const view = viewport.current;
      const anchor = view && anchorAt(view);
      if (!anchor) return;
      // A slow fetch can finish after the reader has scrolled back to the
      // opposite edge. Keep their visible row instead of evicting it.
      const visible = Number(anchor.row.dataset.turn);
      if (visible < next.historyStart || visible >= endOf(next)) return;

      restore.current = anchor;
      setRange({ id, page: next });
    } catch {
      if (!signal.aborted) setFailed(where);
    } finally {
      if (!signal.aborted) {
        request.current = undefined;
        setLoading(false);
      }
    }
  }

  const fetchEdge = useEffectEvent((direction: Direction) => {
    if (!request.current && direction !== failed) void move(direction);
  });

  // Only observe changes to the visible range. Typing and model progress
  // should never force layout reads or churn the scroll listener.
  const hasEarlier = page.historyStart > 0;
  useLayoutEffect(() => {
    const view = viewport.current;
    if (!view || (!hasEarlier && latest) || loading) return;
    const onScroll = () => {
      if (request.current || !view.clientHeight) return;
      const previous = lastTop.current;
      const top = view.scrollTop;
      if (top === previous) return;
      lastTop.current = top;
      const height = view.scrollHeight - view.clientHeight;
      const margin = Math.min(view.clientHeight * 1.5, 1200, Math.max(0, height / 3));
      if (hasEarlier && top <= margin && (previous === undefined || top < previous)) {
        fetchEdge('earlier');
      } else if (!latest && height - top <= margin + 1 && (previous === undefined || top > previous)) {
        fetchEdge('later');
      }
    };
    // A slow request can finish after the reader has reversed direction.
    const frame = requestAnimationFrame(onScroll);
    view.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      view.removeEventListener('scroll', onScroll);
    };
  }, [viewport, id, hasEarlier, latest, loading, page.historyStart, page.history.length]);

  function follow() {
    request.current?.abort();
    request.current = undefined;
    restore.current = 'latest';
    setLoading(false);
    setFailed(undefined);
    setRange(id ? { id } : undefined);
  }

  return { page, total, latest, failed, loading, follow, retry: () => failed && move(failed) };
}
