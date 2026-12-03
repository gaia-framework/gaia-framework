import type { Response } from 'express';
import { MachineRouteUnavailableError } from '../../../../../shared/domain/errors/MachineRouteUnavailableError.js';
import type { DesktopVideoBinding, DesktopVideoTransport } from '../../../../../shared/application/services/workspaces/desktop/DesktopVideoTransport.js';

/** Stream IVF frame records, beginning at a VP8 keyframe. There is no persistent frame or delivery queue. */
export interface AuthorizedDesktopView {
  readonly binding: DesktopVideoBinding;
  readonly vp8ContentType: string;
  readonly expiresAt: number;
  readonly revalidate: () => Promise<unknown>;
  readonly requireWaitAuthority?: () => Promise<void>;
  readonly lifetime: AbortController;
}

/** Deployment-selected viewer adapter; each provider receives the same short-lived owner authority. */
export abstract class DesktopViewProvider {
  readonly provider?: 'https' | 'livekit';

  forProfile?(profileId: string): DesktopViewProvider;

  abstract open(res: Response, view: AuthorizedDesktopView): Promise<void>;
}

export class HttpsDesktopViewProvider extends DesktopViewProvider {
  constructor(private readonly bus: DesktopVideoTransport) { super(); }

  open(res: Response, view: AuthorizedDesktopView): Promise<void> {
    return streamDesktopVideo(res, this.bus, view);
  }
}

async function streamDesktopVideo(res: Response, bus: DesktopVideoTransport, view: AuthorizedDesktopView): Promise<void> {
  const { binding, expiresAt, revalidate: authorize, lifetime } = view;
  const { signal } = lifetime;
  let until = 0, checking = false, lastFrame = Date.now(), draining = false, previous = -1n;
  let unsupportedCursor = false;
  let routeMissing = false, acceptFramesFrom = 0;
  const done = new Promise<void>(resolve => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
  const renew = async () => {
    if (checking || signal.aborted) return;
    checking = true;
    const deadline = Math.min(expiresAt, Date.now() + 3000);
    try {
      await authorize();
      signal.throwIfAborted();
      if (deadline <= Date.now()) throw new Error('Desktop authority expired');
      if (routeMissing) {
        acceptFramesFrom = Date.now();
        routeMissing = false;
      }
      until = deadline;
      await bus.publish(binding, 'demand', String(deadline));
    } catch (error) {
      until = 0;
      previous = -1n;
      // A renewing runner can temporarily have no route. Hold the reader, discard frames,
      // and require fresh authority and a new keyframe before sending anything else.
      if (error instanceof MachineRouteUnavailableError) routeMissing = true;
      else lifetime.abort();
    } finally { checking = false; }
  };
  const preparation = setTimeout(() => lifetime.abort(), 6500);
  try {
    await bus.subscribe(binding, 'frame', raw => {
      if (binding.localCursor && raw === 'local-cursor-unavailable') {
        unsupportedCursor = true;
        lifetime.abort();
        return;
      }
      if (raw === 'ready') {
        void renew();
        return;
      }
      const now = Date.now();
      if (signal.aborted || now >= until || res.destroyed || draining || raw.length > 350000) return;
      const frame = readFrame(raw, acceptFramesFrom, now, previous);
      if (!frame) return;
      previous = frame.readBigUInt64LE(4);
      if (!res.headersSent) {
        res.set({
          'Content-Type': view.vp8ContentType, 'Cache-Control': 'private, no-store, no-transform',
          'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff'
        });
      }
      lastFrame = now;
      if (!res.write(frame)) {
        draining = true;
        res.once('drain', () => { draining = false; });
      }
    }, signal);
    clearTimeout(preparation);
    const tick = setInterval(() => {
      if (Date.now() >= expiresAt || (until && Date.now() >= until) || Date.now() - lastFrame > 6500) lifetime.abort();
      else void renew();
    }, 900);
    try {
      void renew();
      await done;
    } finally { clearInterval(tick); }
    if (res.headersSent) res.end();
    else if (!res.destroyed) res.status(503).json({ code: unsupportedCursor ? 'desktop_local_cursor_unavailable' : 'workspace_gui_unavailable' });
  } finally {
    clearTimeout(preparation);
    lifetime.abort();
  }
}

function readFrame(raw: string, acceptFramesFrom: number, now: number, previous: bigint) {
  const split = raw.indexOf('.');
  const admitted = Number(raw.slice(0, split));
  if (split !== 13 || !Number.isFinite(admitted) || admitted < acceptFramesFrom || Math.abs(now - admitted) > 1000) return;
  const frame = Buffer.from(raw.slice(split + 1), 'base64');
  if (frame.length < 15 || frame.readUInt32LE(0) !== frame.length - 12) return;
  if ((frame[12] & 1) === 0) {
    if (frame.length < 22 || frame.readUIntBE(15, 3) !== 0x9d012a ||
      (frame.readUInt16LE(18) & 16383) !== 1280 || (frame.readUInt16LE(20) & 16383) !== 800) return;
  } else if (previous < 0n || frame.readBigUInt64LE(4) !== previous + 1n) return;

  return frame;
}
