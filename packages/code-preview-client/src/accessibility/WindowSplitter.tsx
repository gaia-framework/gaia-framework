import { useEffectEvent, useLayoutEffect, useRef } from 'react';

type Props = Readonly<{
  label: string;
  className: string;
  unit: 'pixels' | 'percent';
  width: number;
  minimum: number;
  maximum: number;
  step: number;
  preferred: number;
  inert?: boolean;
  onResize: (width: number, commit: boolean) => void;
}>;

// Both Code views render a panel at the right edge of the viewport. Moving the
// separator to the left expands that panel. Only committed drags need saving.
export function WindowSplitter({
  label, className, unit, width, minimum, maximum, step, preferred, inert, onResize,
}: Props) {
  const separator = useRef<HTMLHRElement>(null);
  const frame = useRef(0);
  const pending = useRef<number | null>(null);

  function change(value: number, commit = true) {
    onResize(Math.max(minimum, Math.min(maximum, value)), commit);
  }

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    const delta = event.shiftKey ? step * 5 : step;
    const sizes: Record<string, number> = {
      Home: minimum,
      End: maximum,
      ArrowLeft: width + delta,
      ArrowRight: width - delta,
      Enter: preferred,
    };
    if (!Object.hasOwn(sizes, event.key)) return;
    event.preventDefault();
    change(sizes[event.key]);
  });
  const reset = useEffectEvent(() => change(preferred));

  useLayoutEffect(() => {
    const node = separator.current;
    if (!node || inert) return;
    // A focusable separator is a window splitter. Keep the keyboard stop and
    // its actions active together only while the panel can be controlled.
    node.tabIndex = 0;
    node.addEventListener('keydown', keyDown);
    node.addEventListener('dblclick', reset);
    return () => {
      node.removeAttribute('tabindex');
      node.removeEventListener('keydown', keyDown);
      node.removeEventListener('dblclick', reset);
      delete node.dataset.dragging;
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      pending.current = null;
    };
  }, [inert]);

  return (
    <hr
      ref={separator}
      className={className}
      inert={inert}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      aria-valuenow={width}
      aria-valuetext={width + ' ' + unit}
      title="Drag or use arrow keys to resize. Double-click or press Enter to reset."
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.dataset.dragging = 'true';
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const pixels = window.innerWidth - event.clientX;
        pending.current = unit === 'pixels' ? Math.round(pixels) : (100 * pixels) / window.innerWidth;
        if (frame.current) return;
        frame.current = requestAnimationFrame(() => {
          frame.current = 0;
          if (pending.current !== null) change(pending.current, false);
        });
      }}
      onLostPointerCapture={(event) => {
        delete event.currentTarget.dataset.dragging;
        cancelAnimationFrame(frame.current);
        frame.current = 0;
        if (pending.current !== null) change(pending.current);
        pending.current = null;
      }}
    />
  );
}
