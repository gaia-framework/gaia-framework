import { useState, useRef, useEffect } from 'react';

export function Divider({ inert }: Readonly<{ inert: boolean }>) {
  const [width, setWidth] = useState(Number(localStorage.getItem('code-width')) || 42);
  const frame = useRef(0);
  const nextWidth = useRef(width);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  function slide(value: number, persist = true) {
    const next = Math.min(68, Math.max(32, Math.round(value * 100) / 100));
    document.documentElement.style.setProperty('--code-width', next + 'vw');
    if (persist) localStorage.setItem('code-width', String(next));
    setWidth(next);
  }
  const divider = useRef<HTMLHRElement>(null);
  useEffect(() => {
    const element = divider.current;
    if (!element || inert) return;
    const resize = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      slide(width + (event.key === 'ArrowLeft' ? 2 : -2));
    };
    const reset = () => slide(42);
    element.addEventListener('keydown', resize);
    element.addEventListener('dblclick', reset);
    return () => {
      element.removeEventListener('keydown', resize);
      element.removeEventListener('dblclick', reset);
    };
  }, [width, inert]);

  return (
    <hr
      ref={divider}
      className="divider"
      inert={inert}
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Review panel width"
      aria-valuemin={32}
      aria-valuemax={68}
      aria-valuenow={width}
      onPointerDown={(e) => {
        e.preventDefault();
        nextWidth.current = width;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        nextWidth.current = 100 * (1 - e.clientX / innerWidth);
        if (!frame.current)
          frame.current = requestAnimationFrame(() => {
            frame.current = 0;
            slide(nextWidth.current, false);
          });
      }}
      onLostPointerCapture={() => {
        cancelAnimationFrame(frame.current);
        frame.current = 0;
        slide(nextWidth.current);
      }}
    />
  );
}
