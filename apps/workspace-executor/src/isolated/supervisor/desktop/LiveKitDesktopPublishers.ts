import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { guiObject, type GuiReady } from '../../protocol/GuiDeliveryFrames.js';

const executable = '/usr/local/libexec/gaia-desktop-publisher';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const leaseMs = 3000;
const maxSessions = 4;

export function hasDesktopPublisher(): boolean {
  try {
    accessSync(executable, constants.X_OK);
    return true;
  } catch { return false; }
}

interface Grant {
  readonly sessionId: string;
  readonly subscriberIdentity: string;
  readonly frameRate: 12 | 30 | 60;
  readonly localCursor: boolean;
  readonly url: string;
  readonly publisherToken: string;
}

export interface DesktopPublisherProcess {
  renew(expiresAt: number): void;
  stop(): void;
}

type Launch = (grant: Grant, expiresAt: number, closed: () => void) => DesktopPublisherProcess;
const launch: Launch = (grant, expiresAt, closed) => {
  const child = spawn(executable, [], { stdio: ['pipe', 'ignore', 'ignore'], env: {}, shell: false });
  const stop = () => {
    child.stdin.destroy();
    child.kill('SIGKILL');
  };
  child.once('error', closed);
  child.once('close', closed);
  child.stdin.on('error', stop);
  const send = (message: unknown) => {
    if (!child.stdin.writable || child.stdin.writableLength > 32768) {
      stop();
      return;
    }
    child.stdin.write(JSON.stringify(message) + '\n');
  };
  send({
    url: grant.url, token: grant.publisherToken, subscriberIdentity: grant.subscriberIdentity,
    frameRate: grant.frameRate, localCursor: grant.localCursor, expiresAt
  });
  return { renew: deadline => send({ expiresAt: deadline }), stop };
};

function safeEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'wss:' && !!url.hostname && !url.username && !url.password && !url.search && !url.hash && !value.includes('?');
  } catch { return false; }
}

function readGrant(r: Record<string, unknown>, sessionId: string): Grant | undefined {
  if (typeof r.subscriberIdentity !== 'string' || !uuid.test(r.subscriberIdentity)
    || (r.frameRate !== 12 && r.frameRate !== 30 && r.frameRate !== 60) || typeof r.localCursor !== 'boolean'
    || !safeEndpoint(r.url) || typeof r.publisherToken !== 'string' || !r.publisherToken || r.publisherToken.length > 16384) return;
  return {
    sessionId, subscriberIdentity: r.subscriberIdentity, frameRate: r.frameRate, localCursor: r.localCursor,
    url: r.url, publisherToken: r.publisherToken
  };
}

interface Active {
  readonly grant: Grant;
  publisher: DesktopPublisherProcess;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

/** One manager per authenticated runner socket. A short local lease also bounds a lost stop frame. */
export class LiveKitDesktopPublishers {
  private readonly active = new Map<string, Active>();
  private readonly stopped = new Map<string, number>();
  private rejectNewUntil = 0;
  private sealed = false;

  constructor(private readonly start: Launch = launch, private readonly now = () => Date.now()) { }

  receive(r: unknown, ready: GuiReady, credentialExpiry: number): boolean {
    if (!guiObject(r) || (r.type !== 'workspace.video.livekit.demand' && r.type !== 'workspace.video.livekit.stop')) return false;
    if (this.sealed || r.connectionId !== ready.connectionId || r.workspaceId !== ready.workspaceId || r.generation !== ready.generation
      || typeof r.sessionId !== 'string' || !uuid.test(r.sessionId)) return true;
    const id = r.sessionId;
    if (r.type === 'workspace.video.livekit.stop') {
      this.revoke(id);
      return true;
    }
    if (typeof r.expiresAt !== 'number' || !Number.isSafeInteger(r.expiresAt)) return true;
    const now = this.now();
    const expiresAt = Math.min(r.expiresAt, now + leaseMs, Date.parse(ready.expiresAt), credentialExpiry);
    if (!Number.isFinite(expiresAt) || expiresAt <= now) return true;
    const grant = readGrant(r, id);
    if (!grant) return true;
    this.demand(grant, now, expiresAt);

    return true;
  }

  private demand(grant: Grant, now: number, expiresAt: number): void {
    const id = grant.sessionId;
    const entry = this.active.get(id);
    if (entry) {
      if (entry.expiresAt <= now || !sameGrant(entry.grant, grant)) {
        this.revoke(id);
        return;
      }
      if (expiresAt <= entry.expiresAt) return;
      clearTimeout(entry.timer);
      entry.expiresAt = expiresAt;
      entry.timer = this.arm(id, expiresAt);
      entry.publisher.renew(expiresAt);
      return;
    }
    if (this.active.size >= maxSessions || now < this.rejectNewUntil || (this.stopped.get(id) ?? 0) > now) return;
    let publisher: DesktopPublisherProcess;
    const closed = () => { if (this.active.get(id)?.publisher === publisher) this.revoke(id); };
    try { publisher = this.start(grant, expiresAt, closed); }
    catch {
      this.revoke(id);
      return;
    }
    this.active.set(id, { grant, publisher, expiresAt, timer: this.arm(id, expiresAt) });
  }

  private arm(id: string, expiresAt: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => this.revoke(id), Math.max(0, expiresAt - this.now()));
    timer.unref();
    return timer;
  }

  private revoke(id: string): void {
    const now = this.now();
    for (const [key, expiry] of this.stopped) if (expiry <= now) this.stopped.delete(key);
    // A stop may precede an already in-flight heartbeat. Retire its UUID for the
    // full validity window; under churn, fail closed without growing the cache.
    if (this.stopped.size < 128) this.stopped.set(id, now + leaseMs);
    else this.rejectNewUntil = now + leaseMs;
    const entry = this.active.get(id);
    if (!entry) return;
    this.active.delete(id);
    clearTimeout(entry.timer);
    entry.publisher.stop();
  }

  seal(): void {
    this.sealed = true;
    for (const id of this.active.keys()) this.revoke(id);
    this.stopped.clear();
  }
}

function sameGrant(a: Grant, b: Grant): boolean {
  return a.subscriberIdentity === b.subscriberIdentity && a.frameRate === b.frameRate && a.localCursor === b.localCursor
    && a.url === b.url && a.publisherToken === b.publisherToken;
}
