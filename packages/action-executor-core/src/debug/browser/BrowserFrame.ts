import { setTimeout as delay } from 'node:timers/promises';
import { browserViewport } from './BrowserInput.js';
import { AdapterDeclined, type DapChannel } from '../adapters/DapChannel.js';
import { browserFailure } from '../Guard.js';

type Gesture = { command: 'click' | 'browserInput'; args: object };
type Channel = Pick<DapChannel, 'request'>;

/** Each gesture is dispatched once. Only a declined, read-only capture may be repeated. */
export async function readBrowserFrame(
  channel: Channel,
  active: () => boolean,
  resizable: boolean,
  gesture?: Gesture,
) {
  if (!active()) throw browserFailure('browser_disconnected');
  if (
    resizable &&
    gesture?.command === 'browserInput' &&
    'operation' in gesture.args &&
    gesture.args.operation === 'resize'
  ) {
    return resizeAndCapture(channel, active, gesture.args);
  }
  if (gesture) {
    try {
      await channel.request(gesture.command, gesture.args);
    } catch {
      if (!active()) throw browserFailure('browser_disconnected');
      throw browserFailure('browser_input_unconfirmed');
    }
  }

  return captureFrame(channel, active, resizable);
}

// A resize is the one input whose outcome can be verified from the next
// frame. A slow acknowledgement must not leave the pane stuck on the old
// coordinate system. Never infer the result of a click, key or submit this way.
async function resizeAndCapture(channel: Channel, active: () => boolean, args: object) {
  const target = browserViewport({ ...args });
  const result = channel.request('browserInput', args).then(
    () => 'applied' as const,
    () => 'unconfirmed' as const,
  );
  const timer = new AbortController();
  const status = await Promise.race([result, delay(1500, 'pending' as const, { signal: timer.signal })]);
  timer.abort();
  const matches = (frame: Awaited<ReturnType<typeof captureFrame>>) =>
    frame.viewport?.width === target.width && frame.viewport.height === target.height;

  const frame = await captureFrame(channel, active, true);
  if (matches(frame)) return frame;
  // A slow guest may have captured the old layout before applying the resize.
  // Wait for the original command before reading again, without reissuing it.
  if (status === 'pending' && (await result) === 'applied') {
    const settled = await captureFrame(channel, active, true);
    if (matches(settled)) return settled;
  }
  if (!active()) throw browserFailure('browser_disconnected');
  throw browserFailure('browser_input_unconfirmed');
}

function elements(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, 48).flatMap(item => {
    if (!item || typeof item.name !== 'string' || typeof item.role !== 'string' ||
      !Number.isInteger(item.x) || !Number.isInteger(item.y) ||
      item.x < 0 || item.y < 0 || item.x >= 4096 || item.y >= 4096) return [];
    return [{ role: String(item.role).slice(0, 24), name: String(item.name).slice(0, 100),
      x: Number(item.x), y: Number(item.y) }];
  });
}

async function captureFrame(channel: Channel, active: () => boolean, resizable: boolean) {
  // Chromium can decline a screenshot during a resize or document swap.
  // A timeout is different: the previous request may still be in flight.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!active()) throw browserFailure('browser_disconnected');
    try {
      const frame = await channel.request('capture');
      if (!active()) throw browserFailure('browser_disconnected');
      const capture = parseCapture(frame, resizable);
      if (!capture) break;
      return capture;
    } catch (error) {
      if (!active()) throw browserFailure('browser_disconnected');
      if (attempt || !(error instanceof AdapterDeclined)) break;
      await delay(100);
    }
  }

  throw browserFailure('browser_capture_unavailable');
}

function parseCapture(frame: Record<string, unknown>, resizable: boolean) {
  const { jpeg, page } = frame;
  if (typeof jpeg !== 'string' || !jpeg || jpeg.length >= 500000 || !/^[a-zA-Z0-9+/=]+$/.test(jpeg)) {
    return undefined;
  }
  return {
    jpeg,
    ...(Array.isArray(frame.elements) ? { elements: elements(frame.elements) } : {}),
    page: typeof page === 'string' ? page.slice(0, 512) : '',
    viewport: resizable ? browserViewport(frame) : undefined,
  };
}
