import { useCallback, useLayoutEffect, useRef } from 'react';

type Point = { x: number; y: number };

// Movement shares the authenticated, journaled input channel. Coalesce DOM events
// and keep at most one guest command in flight, including on a slow connection.
export function useDesktopHover(enabled: boolean, workspaceId: string, epoch: number | undefined, send: (point: Point) => Promise<boolean>) {
  const handler = useRef(send);
  useLayoutEffect(() => { handler.current = send; }, [send]);
  const latest = useRef<Point | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const confirmed = useRef<Point | undefined>(undefined);
  const inflight = useRef(false);
  const generation = useRef(0);
  const nextMoveAt = useRef(0);
  const cancel = useCallback(() => {
    ++generation.current;
    confirmed.current = undefined;
    clearTimeout(timer.current);
    timer.current = undefined;
    latest.current = undefined;
  }, []);
  useLayoutEffect(() => {
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      cancel();
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [enabled, workspaceId, epoch, cancel]);

  function schedule() {
    if (timer.current !== undefined || inflight.current) return;
    const scope = generation.current;
    // A physical click often follows the final move in the same display frame.
    // Give pointerdown a chance to cancel that redundant, journaled move.
    timer.current = setTimeout(async () => {
      timer.current = undefined;
      const point = latest.current;
      latest.current = undefined;
      if (!point || document.hidden || scope !== generation.current) return;
      if (confirmed.current?.x === point.x && confirmed.current.y === point.y) return;
      nextMoveAt.current = performance.now() + 33;
      inflight.current = true;
      try {
        const delivered = await handler.current(point);
        if (scope === generation.current) confirmed.current = delivered ? point : undefined;
      }
      finally {
        inflight.current = false;
        if (latest.current) schedule();
      }
    }, Math.max(12, nextMoveAt.current - performance.now()));
  }
  return { cancel, move(point: Point) {
    if (!enabled || document.hidden) return;
    latest.current = point;
    schedule();
  } };
}
