// A small, closed set of user gestures. The client cannot choose a protocol method or URL.
import type { Gesture, Remote, Viewport } from './protocol.js';

const keyCodes = new Map([
  ['Enter', 13],
  ['Tab', 9],
  ['Escape', 27],
  ['Backspace', 8],
  ['Delete', 46],
  ['ArrowUp', 38],
  ['ArrowDown', 40],
  ['ArrowLeft', 37],
  ['ArrowRight', 39],
  ['Home', 36],
  ['End', 35],
  ['PageUp', 33],
  ['PageDown', 34],
  ['Space', 32],
]);

const keyText = new Map([['Enter', '\r'], ['Space', ' ']]);

async function press(remote: Remote, key: string) {
  const shift = key === 'Shift+Tab';
  const code = shift ? 'Tab' : key;
  if (!keyCodes.has(code)) throw new Error('Unsupported key');
  const event = {
    code,
    key: code === 'Space' ? ' ' : code,
    windowsVirtualKeyCode: keyCodes.get(code),
    modifiers: shift ? 8 : 0,
  };
  const text = keyText.get(code);
  await remote('Input.dispatchKeyEvent', { ...event, type: text ? 'keyDown' : 'rawKeyDown', text });
  await remote('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
}

export async function interact(remote: Remote, origin: string, input: Gesture) {
  switch (input.operation) {
    case 'scroll': {
      const { x, y, deltaX, deltaY } = input;
      return remote('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY });
    }
    case 'text':
      return remote('Input.insertText', { text: input.text });
    case 'key':
      return press(remote, input.key);
    case 'reload':
      return remote('Page.reload', { ignoreCache: true });
    case 'back':
    case 'forward': {
      const { currentIndex, entries } = await remote('Page.getNavigationHistory');
      const next = entries[currentIndex + (input.operation === 'back' ? -1 : 1)];
      // Avoid returning to Chromium's startup and sandbox diagnostics pages.
      if (next && new URL(next.url).origin === origin) {
        await remote('Page.navigateToHistoryEntry', { entryId: next.id });
      }
      return;
    }
    default:
      throw new Error('Unsupported browser operation');
  }
}

// Keep the same viewport for input mapping even on image-heavy pages.
export async function capture(remote: Remote, viewport?: Viewport) {
  for (const quality of [75, 45, 20, 8]) {
    const { data } = await remote('Page.captureScreenshot', { format: 'jpeg', quality });
    if (data.length < 500000) return data;
  }
  // A dense page can still exceed the transport budget at minimum quality.
  // Downsample only the picture, preserving the CSS layout and pointer space.
  if (viewport) {
    const { cssVisualViewport } = await remote('Page.getLayoutMetrics');
    const { pageX, pageY } = cssVisualViewport;
    for (const scale of [0.5, 0.25]) {
      const { data } = await remote('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 35,
        clip: { x: pageX, y: pageY, ...viewport, scale },
      });
      if (data.length < 500000) return data;
    }
  }
  throw new Error('The page is too detailed to capture');
}
