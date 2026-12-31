import { useState } from 'react';
import { WindowSplitter } from '@gaia-framework/code-preview-client/react';

const minimum = 32;
const maximum = 68;
const preferred = 42;

function readWidth() {
  try {
    const saved = Number(localStorage.getItem('code-width'));
    if (saved >= minimum && saved <= maximum) return saved;
  } catch {
    // Storage may be unavailable in a private browsing context.
  }
  return preferred;
}

export function Divider({ inert }: Readonly<{ inert: boolean }>) {
  const [width, setWidth] = useState(readWidth);

  function slide(value: number, commit: boolean) {
    const next = Math.round(value * 100) / 100;
    document.documentElement.style.setProperty('--code-width', next + 'vw');
    setWidth(next);
    if (commit) {
      try {
        localStorage.setItem('code-width', String(next));
      } catch {
        // Preserve the new width for this page even if it cannot be saved.
      }
    }
  }

  return (
    <WindowSplitter
      className="divider"
      label="Review panel width"
      inert={inert}
      unit="percent"
      minimum={minimum}
      maximum={maximum}
      preferred={preferred}
      width={width}
      step={2}
      onResize={slide}
    />
  );
}
