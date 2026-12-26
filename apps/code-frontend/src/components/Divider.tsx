import { useState, useRef, useEffect } from 'react';

export function Divider({ inert }: { inert: boolean }) {
  const [width, set] = useState(Number(localStorage.getItem('code-width')) || 42);
  const frame = useRef(0);
  const nextWidth = useRef(width);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  function slide(value: number, persist = true) {
    const next = Math.min(68, Math.max(32, Math.round(value * 100) / 100));
    document.documentElement.style.setProperty('--code-width', next + 'vw');
    if (persist) localStorage.setItem('code-width', String(next));
    set(next);
  }
  return (
    <div
      className="divider"
      inert={inert}
      tabIndex={0}
      role="separator"
      aria-orientation="vertical"
      aria-label="Review panel width"
      aria-valuemin={32}
      aria-valuemax={68}
      aria-valuenow={width}
      onDoubleClick={() => slide(42)}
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
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          slide(width + (e.key === 'ArrowLeft' ? 2 : -2));
        }
      }}
    />
  );
}
