import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, MouseEvent, ClipboardEvent } from 'react';
import type { WorkspaceGuiInput } from '@gaia-framework/browser-sdk';

import { OrderedDesktopPointer, type DesktopPointerSample } from './OrderedDesktopPointer';
import type { DesktopKeyInput } from './DesktopInputChannel';

type Point = { x: number; y: number };
type QueuedInput = { input: WorkspaceGuiInput; feed?: DragFeed | OrderedDesktopPointer };
type Locate = (element: HTMLElement, x: number, y: number, clamp?: boolean) => Point | undefined;
const keys: Record<string, string> = {
  Enter: 'Return', Backspace: 'BackSpace', Escape: 'Escape', Tab: 'Tab',
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', PageDown: 'Next', PageUp: 'Prior',
  Home: 'Home', End: 'End', Delete: 'Delete', Insert: 'Insert', ' ': 'space'
};

function confirmedPointerPosition({ input, feed }: QueuedInput): Point | undefined {
  if (feed instanceof OrderedDesktopPointer) return feed.lastPosition;
  if (input.action === 'gui_click' || input.action === 'gui_double_click' || input.action === 'gui_scroll')
    return { x: input.payload.x, y: input.payload.y };
}

// Only focused surface events can enqueue input. Never carry a queued event across a missing
// receipt, workspace change, focus loss, or handback. Printable repeats can share a text command.
export function useDesktopSurface(enabled: boolean, scope: string, send: (input: WorkspaceGuiInput, operationId?: string) => Promise<boolean>,
  locate: Locate, hover: { move(point: Point): void; cancel(): void }, interactive: boolean,
  updateDrag: (operationId: string, sample: DesktopPointerSample) => Promise<boolean>, orderedPointer = false, hoverGesture = false,
  offerAfterWheel?: (input: DesktopKeyInput) => boolean) {
  const screen = useRef<HTMLButtonElement>(null);
  const dispatch = useRef(send);
  const afterWheel = useRef(offerAfterWheel);
  const generation = useRef(0), running = useRef(false), active = useRef(false);
  const activeWheelGeneration = useRef<number | undefined>(undefined);
  const queue = useRef<QueuedInput[]>([]);
  const pointerGeneration = useRef(0);
  const lastPointer = useRef<Point | undefined>(undefined);
  const delayedHover = useRef<Point | undefined>(undefined);
  const hoverHandler = useRef(hover);
  const resumeHover = useRef<((point: Point) => void) | undefined>(undefined);
  useLayoutEffect(() => { hoverHandler.current = hover; });
  const cancelHover = useCallback(() => {
    delayedHover.current = undefined;
    hoverHandler.current.cancel();
  }, []);
  const native = useRef<OrderedDesktopPointer | undefined>(undefined);
  const leave = useCallback(() => {
    if (native.current?.edges.length === 0) native.current.finish();
    pointerGeneration.current++;
    lastPointer.current = undefined;
    cancelHover();
  }, [cancelHover]);
  const sampleSender = useRef(updateDrag);
  const begin = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const launch = useRef<(() => void) | undefined>(undefined);
  const seal = useCallback(() => {
    native.current?.finish();
    launch.current?.();
  }, []);
  const drag = useRef<{ id: number; start: Point; moved: boolean; live?: DragFeed; native?: OrderedDesktopPointer } | undefined>(undefined);
  const releasedTap = useRef<{ clientX: number; clientY: number; point: Point } | undefined>(undefined);
  const skipClick = useRef(false);
  const [warning, setWarning] = useState('');
  useLayoutEffect(() => {
    dispatch.current = send;
    sampleSender.current = updateDrag;
    afterWheel.current = offerAfterWheel;
  });
  const tap = useRef<{ point: Point; timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  const clear = useCallback(() => {
    leave();
    releasedTap.current = undefined;
    clearTimeout(begin.current);
    begin.current = undefined;
    launch.current = undefined;
    native.current?.finish();
    native.current = undefined;
    drag.current?.live?.release();
    clearTimeout(tap.current?.timer);
    tap.current = undefined;
    generation.current++;
    for (const queued of queue.current) queued.feed?.stop();
    queue.current = [];
    drag.current = undefined;
    skipClick.current = false;
  }, [leave]);
  useLayoutEffect(() => {
    active.current = enabled;
    clear();
    setWarning('');
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', clear);
    return () => {
      active.current = false;
      clear();
      window.removeEventListener('blur', clear);
      document.removeEventListener('visibilitychange', clear);
    };
  }, [scope, enabled, clear]);

  const enqueue = useCallback((input: WorkspaceGuiInput, feed?: DragFeed | OrderedDesktopPointer) => {
    if (!active.current || document.hidden) return;
    // Only the immediately following key can travel ahead of its wheel receipt.
    // When accepted, the owning wheel waits for both original results before draining this queue.
    if (activeWheelGeneration.current === generation.current && !queue.current.length && (input.action === 'gui_type' || input.action === 'gui_keypress') &&
      afterWheel.current?.(input)) return;
    const last = queue.current.at(-1)?.input;
    if (last?.action === 'gui_type' && input.action === 'gui_type' && last.payload.text.length + input.payload.text.length <= 10000) {
      last.payload.text += input.payload.text;
    } else if (last?.action === 'gui_scroll' && input.action === 'gui_scroll' &&
      last.payload.x === input.payload.x && last.payload.y === input.payload.y &&
      Math.abs(last.payload.scroll_y + input.payload.scroll_y) <= 100 && Math.abs(last.payload.scroll_x + input.payload.scroll_x) <= 100) {
      last.payload.scroll_y += input.payload.scroll_y;
      last.payload.scroll_x += input.payload.scroll_x;
    } else if (queue.current.length < 32) queue.current.push({ input, feed });
    else {
      feed?.stop();
      setWarning('Input is arriving faster than the connection can deliver it. Pause and check the desktop.');
      return;
    }
    if (running.current) return;
    running.current = true;
    void (async () => {
      try {
        while (active.current && queue.current.length && !document.hidden) {
          const before = generation.current;
          const next = queue.current.shift()!;
          activeWheelGeneration.current = next.input.action === 'gui_scroll' ? before : undefined;
          const pointerScope = pointerGeneration.current;
          let ok: boolean;
          try {
            if (next.feed instanceof OrderedDesktopPointer && next.input.action === 'gui_drag') {
              // The sender may still be waiting for a hover receipt. It freezes the complete
              // edge prefix at admission, after that wait, together with the operation identity.
              next.input.payload.buttonEdges = next.feed.edges;
            }
            next.feed?.start();
            ok = await dispatch.current(next.input, next.feed?.id);
          }
          finally {
            activeWheelGeneration.current = undefined;
            next.feed?.stop();
            if (native.current === next.feed) native.current = undefined;
          }
          if (generation.current !== before) continue;
          if (!ok) {
            for (const discarded of queue.current) discarded.feed?.stop();
            delayedHover.current = undefined;
            queue.current = [];
            break;
          }
          // Ignore a stationary move after a confirmed pointer action. A real move or leave
          // invalidates the observed guest position while the receipt is in flight.
          if (pointerGeneration.current === pointerScope) {
            lastPointer.current = confirmedPointerPosition(next) ?? lastPointer.current;
          }
        }
      } finally {
        running.current = false;
        const point = delayedHover.current;
        delayedHover.current = undefined;
        if (point && active.current && !document.hidden && !tap.current) resumeHover.current?.(point);
      }
    })();
  }, []);

  const flushTap = useCallback(() => {
    seal();
    const pending = tap.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    tap.current = undefined;
    enqueue({ action: 'gui_click', payload: { ...pending.point, button: 1 } });
  }, [enqueue, seal]);

  useEffect(() => {
    const el = screen.current;
    if (!enabled || !el) return;
    let dx = 0, dy = 0;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      const point = locate(el, event.clientX, event.clientY);
      if (!point) return;
      event.preventDefault();
      flushTap();
      cancelHover();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1;
      dx += event.deltaX * scale;
      dy += event.deltaY * scale;
      const steps = (value: number) => Math.max(-2, Math.min(2, Math.trunc(value / 40)));
      const x = steps(dx), y = steps(dy);
      if (!x && !y) return;
      dx %= 40;
      dy %= 40;
      enqueue({ action: 'gui_scroll', payload: { ...point, scroll_x: x * 50, scroll_y: y * 50 } });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [enabled, locate, cancelHover, enqueue, flushTap]);

  function keyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!enabled || event.nativeEvent.isComposing || event.key === 'Dead') return;
    if (event.shiftKey && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.blur();
      return;
    }
    cancelHover();
    flushTap();
    const shortcut = event.ctrlKey || event.metaKey || event.altKey;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') return; // native paste supplies the text
    if (!shortcut && [...event.key].length === 1) {
      event.preventDefault();
      event.stopPropagation();
      enqueue({ action: 'gui_type', payload: { text: event.key } });
      return;
    }
    const key = keys[event.key] ?? (/^[a-z0-9]$/i.test(event.key) || /^F(?:[1-9]|1[0-2])$/.test(event.key) ? event.key : undefined);
    if (!key) return;
    event.preventDefault();
    event.stopPropagation();
    enqueue({
      action: 'gui_keypress', payload: {
        keys: [event.ctrlKey || event.metaKey ? 'ctrl' : '', event.altKey ? 'alt' : '',
        event.shiftKey ? 'shift' : '', key.length === 1 ? key.toLowerCase() : key].filter(Boolean)
      }
    });
  }
  function movePointer(point: Point) {
    if (!active.current || document.hidden) return;
    if (lastPointer.current?.x === point.x && lastPointer.current.y === point.y && !running.current && !tap.current) return;
    if (lastPointer.current) lastPointer.current = undefined;
    if (hoverGesture && orderedPointer && !tap.current && native.current?.move(point)) return;
    pointerGeneration.current++;
    if (hoverGesture && orderedPointer && !tap.current) {
      if (!running.current) {
        // Claim the same bounded native gesture with the button up. Press/release
        // prefixes can now follow over its authorized progress channel while it is open.
        const feed = new OrderedDesktopPointer(point, (id, sample) => sampleSender.current(id, sample), false);
        native.current = feed;
        enqueue({ action: 'gui_drag', payload: { interactive: true, path: [point, point], buttonEdges: [] } }, feed);
        return;
      }
    }
    if (tap.current || running.current) delayedHover.current = point;
    else hoverHandler.current.move(point);
  }
  useLayoutEffect(() => { resumeHover.current = movePointer; });
  return {
    screen, warning, clear, dragging: () => !!drag.current, cancelHover, leave,
    hover: movePointer,
    keyDown, paste(event: ClipboardEvent<HTMLButtonElement>) {
      if (!enabled) return;
      event.preventDefault();
      cancelHover();
      flushTap();
      const text = event.clipboardData.getData('text/plain');
      if (text.length > 10000 || text.includes('\0')) {
        setWarning('Paste up to 10,000 characters at a time.');
        return;
      }
      if (text) enqueue({ action: 'gui_type', payload: { text } });
    },
    down(event: PointerEvent<HTMLButtonElement>) {
      releasedTap.current = undefined;
      cancelHover();
      if (!enabled || !event.isPrimary || event.button !== 0) return;
      const start = locate(event.currentTarget, event.clientX, event.clientY);
      if (!start) return;
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      skipClick.current = false;
      drag.current = { id: event.pointerId, start, moved: false };

      if (orderedPointer) {
        if (native.current?.append(start, true)) {
          drag.current.native = native.current;
          return;
        }
        seal();
        const feed = new OrderedDesktopPointer(start, (id, sample) => sampleSender.current(id, sample));
        native.current = feed;
        drag.current.native = feed;

        // A short tap can carry both edges together. A held press starts admission after 8 ms.
        const open = () => {
          clearTimeout(begin.current);
          begin.current = undefined;
          launch.current = undefined;
          enqueue({ action: 'gui_drag', payload: { interactive: true, path: [start, start], buttonEdges: feed.edges.slice() } }, feed);
        };
        launch.current = open;
        begin.current = setTimeout(open, 8);
      }
    },
    move(event: PointerEvent<HTMLButtonElement>) {
      const gesture = drag.current;
      if (!gesture || gesture.id !== event.pointerId) return;
      const point = locate(event.currentTarget, event.clientX, event.clientY, true);
      if (!point) return;
      if (Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) >= 4) gesture.moved = true;
      if (gesture.native) {
        if (gesture.moved) launch.current?.();
        gesture.native.move(point);
        return;
      }
      if (gesture.moved && lastPointer.current) leave();
      if (gesture.moved) flushTap();
      if (!gesture.moved || !interactive) return;
      if (!gesture.live) {
        const feed = new DragFeed(point, (id, sample) => sampleSender.current(id, sample));
        gesture.live = feed;
        enqueue({ action: 'gui_drag', payload: { interactive: true, path: [gesture.start, point] } }, feed);
      }
      gesture.live.move(point);
    },
    up(event: PointerEvent<HTMLButtonElement>) {
      const gesture = drag.current;
      if (!gesture || gesture.id !== event.pointerId) return;
      drag.current = undefined;
      const end = locate(event.currentTarget, event.clientX, event.clientY, true);
      // The guest can finish a bounded gesture while the physical button is still down.
      // Its eventual release belongs to that gesture even if its channel has already closed.
      if (gesture.native) {
        if (end) gesture.native.append(end, false);
        else gesture.native.finish();
        launch.current?.();
        skipClick.current = true;
        return;
      }
      if (gesture.live) {
        skipClick.current = true;
        if (end) gesture.live.move(end);
        gesture.live.release();
        return;
      }
      if (end && (gesture.moved || Math.hypot(end.x - gesture.start.x, end.y - gesture.start.y) >= 4)) {
        skipClick.current = true;
        enqueue({ action: 'gui_drag', payload: { path: [gesture.start, end] } });
      } else if (end) {
        releasedTap.current = { clientX: event.clientX, clientY: event.clientY, point: end };
      }
    },
    click(event: MouseEvent<HTMLButtonElement>, fallback: Point) {
      if (skipClick.current) {
        skipClick.current = false;
        return;
      }
      // Chrome rounds click coordinates to CSS pixels. Prefer the matching pointerup so
      // a stationary mouse cannot land on two different guest pixels in a scaled viewer.
      const release = releasedTap.current;
      releasedTap.current = undefined;
      const matched = release && Math.abs(release.clientX - event.clientX) < 1 && Math.abs(release.clientY - event.clientY) < 1;
      const point = event.detail === 0 ? fallback : matched ? release.point : locate(event.currentTarget, event.clientX, event.clientY);
      if (!point) return;
      // Collapse a quick native pair into one guest double-click. Waiting for the first
      // network receipt between two clicks can exceed Firefox's double-click threshold.
      if (event.detail === 2 && tap.current && Math.hypot(point.x - tap.current.point.x, point.y - tap.current.point.y) <= 6) {
        clearTimeout(tap.current.timer);
        tap.current = undefined;
        enqueue({ action: 'gui_double_click', payload: point });
        return;
      }
      flushTap();
      if (event.detail === 1) tap.current = { point, timer: setTimeout(flushTap, 190) };
      else enqueue({ action: 'gui_click', payload: { ...point, button: 1 } });
    },
    context(event: MouseEvent<HTMLButtonElement>) {
      if (!enabled) return;
      event.preventDefault();
      flushTap();
      cancelHover();
      const point = locate(event.currentTarget, event.clientX, event.clientY);
      if (point) enqueue({ action: 'gui_click', payload: { ...point, button: 3 } });
    }
  };
}

// Samples carry only the newest absolute point. Repeating a release cannot start another
// drag. Stop on the original receipt, or at a bounded deadline if the browser disconnects.
class DragFeed {
  readonly id = crypto.randomUUID();
  private sequence = 0;
  private ended = false;
  private stopped = false;
  private timer?: ReturnType<typeof setTimeout>;
  private expires = 0;

  constructor(private point: Point, private readonly deliver:
    (id: string, sample: Point & { sequence: number; release: boolean }) => Promise<boolean>) { }

  start() {
    this.expires = performance.now() + 14_000;
    this.schedule(25);
  }

  move(point: Point) { if (!this.ended) this.point = point; }

  release() { this.ended = true; }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private schedule(ms: number) {
    if (this.stopped || performance.now() >= this.expires) return;
    this.timer = setTimeout(() => void this.flush(), ms);
  }

  private async flush() {
    if (this.stopped) return;
    const release = this.ended;
    try {
      const accepted = await this.deliver(this.id, { ...this.point, sequence: ++this.sequence, release });
      if (accepted && release) {
        this.stop();
        return;
      }
    } catch { /* An early sample can precede admission. Only the current point or release is offered again. */ }
    this.schedule(30);
  }
}
