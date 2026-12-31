import { CodeError, requireCode } from '../Guard.js';

const navigationKeys = new Set([
  'Enter',
  'Tab',
  'Shift+Tab',
  'Escape',
  'Backspace',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Space',
]);

function integer(value: unknown, min: number, max: number) {
  requireCode(typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max);
  return value;
}

export type BrowserViewport = { width: number; height: number };
export const defaultViewport: BrowserViewport = { width: 1280, height: 720 };

// Limit the renderer's memory footprint, not the size of the containing window.
export function browserViewport(input: Record<string, unknown>): BrowserViewport {
  const width = integer(input.width, 160, 4096);
  const height = integer(input.height, 160, 4096);
  const scale = Math.min(1, Math.sqrt(8388608 / (width * height)));
  return { width: Math.floor(width * scale), height: Math.floor(height * scale) };
}

export function browserPoint(input: Record<string, unknown>, viewport = defaultViewport) {
  return {
    x: integer(input.x, 0, viewport.width - 1),
    y: integer(input.y, 0, viewport.height - 1),
  };
}

// Construct a new packet per action. Never forward client-supplied browser protocol fields.
export function browserInput(input: Record<string, unknown>, viewport = defaultViewport) {
  const { operation } = input;
  switch (operation) {
    case 'text': {
      const { text } = input;
      requireCode(
        typeof text === 'string' && text.length > 0 && text.length <= 1024 && !/[\p{Cc}\p{Cs}]/u.test(text),
        'Send up to 1,024 printable characters.',
      );
      return { operation, text };
    }
    case 'key': {
      const { key } = input;
      requireCode(typeof key === 'string' && navigationKeys.has(key), 'Unsupported browser key.');
      return { operation, key };
    }
    case 'resize':
      return { operation, ...browserViewport(input) };
    case 'scroll': {
      const deltaX = integer(input.deltaX, -1200, 1200);
      const deltaY = integer(input.deltaY, -1200, 1200);
      requireCode(deltaX || deltaY, 'Use a nonzero scroll distance.');
      return { operation, ...browserPoint(input, viewport), deltaX, deltaY };
    }
    case 'reload':
    case 'back':
    case 'forward':
      return { operation };
    default:
      throw new CodeError(400, 'Unsupported browser input.');
  }
}
