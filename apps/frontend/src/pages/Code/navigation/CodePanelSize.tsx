import { useEffect, useState } from 'react';
import { WindowSplitter } from '@gaia-framework/code-preview-client/react';

const preferredWidth = 800;
const minimum = 560;
const maximum = 1280;
const storageKey = 'gaia.code.panel.width';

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

export function CodePanelResize({ width, setWidth }: Readonly<ReturnType<typeof useCodePanelSize>>) {
  const [viewport, setViewport] = useState(window.innerWidth);
  useEffect(() => {
    const update = () => setViewport(window.innerWidth);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  const limit = Math.max(minimum, Math.min(maximum, viewport));
  return (
    <WindowSplitter
      className="code-sheet-resize"
      label="Panel width"
      unit="pixels"
      minimum={minimum}
      maximum={limit}
      width={Math.min(width, limit)}
      preferred={preferredWidth}
      step={16}
      onResize={setWidth}
    />
  );
}
