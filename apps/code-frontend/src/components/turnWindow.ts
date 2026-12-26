import type { CodeHistoryPage, CodeSession } from '@gaia-framework/code-preview-client';

export type TurnWindow = Pick<CodeHistoryPage, 'historyStart' | 'history'>;
export type Direction = 'earlier' | 'later';
export const pageSize = 40;
const retained = pageSize * 2;

export function tailOf(session?: Pick<CodeSession, 'history' | 'historyStart'>): TurnWindow {
  const items = session?.history ?? [];
  const skip = Math.max(0, items.length - pageSize);
  return {
    historyStart: (session?.historyStart ?? 0) + skip,
    history: skip ? items.slice(skip) : items,
  };
}

export function endOf(page: TurnWindow) {
  return page.historyStart + page.history.length;
}

// The current snapshot wins where it overlaps a cached page. A stream
// update must never move the viewport to a non-adjacent range.
export function refreshWindow(page: TurnWindow | undefined, tail: TurnWindow): TurnWindow {
  if (!page || endOf(page) > endOf(tail)) return tail;
  if (endOf(page) <= tail.historyStart) return page;
  const start = page.historyStart;
  const split = Math.max(start, tail.historyStart);
  return {
    historyStart: start,
    history: [
      ...page.history.slice(0, split - start),
      ...tail.history.slice(split - tail.historyStart, endOf(page) - tail.historyStart),
    ],
  };
}

export function extendWindow(current: TurnWindow, page: TurnWindow, direction: Direction): TurnWindow {
  const [left, right] = direction === 'earlier' ? [page, current] : [current, page];
  if (!page.history.length || endOf(left) !== right.historyStart) throw new Error('Conversation changed');
  const combined = [...left.history, ...right.history];
  const skip = direction === 'earlier' ? 0 : Math.max(0, combined.length - retained);
  return {
    historyStart: left.historyStart + skip,
    history: combined.slice(skip, skip + retained),
  };
}
