import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Response } from 'express';
import { MachineRouteUnavailableError } from '../../../../../shared/domain/errors/MachineRouteUnavailableError.js';
import type { DesktopVideoTransport } from '../../../../../shared/application/services/workspaces/desktop/DesktopVideoTransport.js';
import { DesktopViewProvider, HttpsDesktopViewProvider, type AuthorizedDesktopView } from './WorkspaceDesktopVideoResponse.js';
import type { DesktopLiveKitRooms, DesktopRoom } from './DesktopLiveKitRooms.js';

/** A private room for this HTTP view only. The open response carries authorization heartbeats, never media. */
export class LiveKitDesktopViewProvider extends DesktopViewProvider {
  readonly provider = 'livekit' as const;

  private readonly https: HttpsDesktopViewProvider;

  constructor(private readonly bus: DesktopVideoTransport, private readonly rooms: Pick<DesktopLiveKitRooms, 'open' | 'close'>) {
    super();
    this.https = new HttpsDesktopViewProvider(bus);
  }

  forProfile(profileId: string): DesktopViewProvider {
    return this.bus.providerForProfile?.(profileId) === 'https' ? this.https : this;
  }

  async open(res: Response, view: AuthorizedDesktopView): Promise<void> {
    const { binding, lifetime, expiresAt } = view;
    const { signal } = lifetime;
    const sessionId = randomUUID();
    let room: DesktopRoom | undefined;
    let deadline = 0;
    let lastReady = 0;
    let renewing = false;
    const done = new Promise<void>(resolve => {
      if (signal.aborted) resolve();
      else signal.addEventListener('abort', () => resolve(), { once: true });
    });
    const close = () => lifetime.abort();
    const setup = setTimeout(close, 8000);
    let interval: ReturnType<typeof setInterval> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const write = (line: object) => {
      if (!res.write(JSON.stringify(line) + '\n')) close();
    };
    const renew = async () => {
      if (renewing || signal.aborted || !room) return;
      renewing = true;
      const until = Math.min(Date.now() + 3000, expiresAt);
      try {
        await revalidateLease(view, res, deadline);
        if (signal.aborted || until <= Date.now() || (deadline && Date.now() >= deadline)) return close();
        deadline = until;
        clearTimeout(watchdog);
        watchdog = setTimeout(close, until - Date.now());
        await this.bus.publish(binding, 'livekit-demand', JSON.stringify({
          type: 'demand', sessionId,
          url: room.url, publisherToken: room.publisherToken, subscriberIdentity: room.identity, expiresAt: until
        }));
        if (signal.aborted) return;
        if (res.headersSent && Date.now() - lastReady >= 3000) return close();
      } catch { close(); } finally { renewing = false; }
    };
    try {
      signal.throwIfAborted();
      room = await this.rooms.open();
      signal.throwIfAborted();
      const grant = room;
      await this.bus.subscribe(binding, 'livekit-ready', raw => {
        if (raw !== sessionId || signal.aborted || !deadline || Date.now() >= deadline || res.destroyed) return;
        lastReady = Date.now();
        if (res.headersSent) {
          write({ type: 'heartbeat' });
          return;
        }
        clearTimeout(setup);
        res.set({
          'Content-Type': 'application/vnd.gaia.livekit+ndjson', 'Cache-Control': 'private, no-store, no-transform',
          'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff'
        });
        write({
          type: 'session', url: grant.url, token: grant.token, room: grant.room, identity: grant.identity,
          publisherIdentity: grant.publisherIdentity, trackName: 'desktop', frameRate: binding.frameRate ?? 12, localCursor: !!binding.localCursor
        });
      }, signal);
      interval = setInterval(() => { void renew(); }, 900);
      void renew();
      await done;
    } finally {
      close();
      clearTimeout(setup);
      clearTimeout(watchdog);
      clearInterval(interval);
      if (!res.destroyed && !res.writableEnded) {
        if (res.headersSent) res.end();
        else res.status(503).json({ code: 'workspace_gui_unavailable' });
      }
      if (room) {
        // Independent retirement. A lost stop or backend crash still expires the guest's capture lease.
        await Promise.allSettled([this.bus.publish(binding, 'livekit-demand', JSON.stringify({ type: 'stop', sessionId })),
        this.rooms.close(room.room)]);
      }
    }
  }
}

// A planned reconnect can outlast one authority read. Only an admitted viewer may
// wait, and only within the lease the guest already holds.
async function revalidateLease(view: AuthorizedDesktopView, res: Response, deadline: number) {
  const { signal } = view.lifetime;
  for (; ;) {
    signal.throwIfAborted();
    if (deadline && Date.now() >= deadline) {
      view.lifetime.abort();
      return;
    }
    try {
      await view.revalidate();
      return;
    }
    catch (error) {
      if (!(error instanceof MachineRouteUnavailableError) || !res.headersSent || !deadline || !view.requireWaitAuthority) throw error;
      await view.requireWaitAuthority();
      await delay(150, undefined, { signal });
    }
  }
}
