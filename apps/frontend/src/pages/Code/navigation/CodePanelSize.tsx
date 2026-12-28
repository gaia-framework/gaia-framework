import { useEffect, useState } from 'react';

const preferredWidth = 800;
const minimum = 560;
const maximum = 1280;
const storageKey = 'gaia.code.panel.width';
const clamp = (value: number) => Math.max(minimum, Math.min(maximum, value));

function readWidth() {
  try {
    const stored = Number(localStorage.getItem(storageKey));
    if (Number.isInteger(stored) && stored >= minimum && stored <= maximum) return stored;
  } catch {
    // The panel still works in browsers that disable local storage.
  }
  return preferredWidth;
}

export function useCodePanelSize() {
  const [width, setWidth] = useState(readWidth);
  useEffect(() => {
    const timeout = window.setTimeout(() => {
      try {
        localStorage.setItem(storageKey, String(width));
      } catch {
        // Keep the in-memory preference.
      }
    }, 200);
    return () => window.clearTimeout(timeout);
  }, [width]);
  return { width, setWidth };
}

export function CodePanelResize({ width, setWidth }: ReturnType<typeof useCodePanelSize>) {
  const [viewport, setViewport] = useState(window.innerWidth);
  useEffect(() => {
    const update = () => setViewport(window.innerWidth);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  const limit = Math.max(minimum, Math.min(maximum, viewport));
  const current = Math.min(width, limit);
  return (
    <div
      role="separator"
      aria-label="Panel width"
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={limit}
      aria-valuenow={current}
      aria-valuetext={current + ' pixels'}
      title="Drag or use arrow keys to resize. Double-click to reset."
      tabIndex={0}
      className="code-sheet-resize"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.dataset.dragging = 'true';
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          setWidth(clamp(Math.min(limit, Math.round(viewport - event.clientX))));
        }
      }}
      onLostPointerCapture={(event) => {
        delete event.currentTarget.dataset.dragging;
      }}
      onDoubleClick={() => setWidth(preferredWidth)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 80 : 16;
        const sizes: Record<string, number> = {
          Home: minimum,
          End: limit,
          ArrowLeft: current + step,
          ArrowRight: current - step,
          Enter: preferredWidth,
        };
        if (!Object.hasOwn(sizes, event.key)) return;
        event.preventDefault();
        setWidth(clamp(Math.min(limit, sizes[event.key])));
      }}
    />
  );
}
