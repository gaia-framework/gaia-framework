import { createHash } from "node:crypto";
import {
  canonicalizeRealtimeMediaStart,
  type RealtimeMediaStartControlMessage,
  type RealtimeMediaLeaseControlMessage,
  type RealtimeMediaStopControlMessage,
} from "@gaia-framework/connected-device-protocol";
import type { DeviceRealtimeMediaChannel } from "../transport/ConnectedDeviceRuntimeTransport.js";
import { RealtimeMediaPublisherError } from "./types.js";
import type {
  LocalAgentLogger,
  RealtimeMediaPublisherHandle,
  RealtimeMediaRuntimeSource,
} from "./types.js";
import { DeviceRealtimeMediaJournal } from "./DeviceRealtimeMediaJournal.js";

const DEFAULT_MAXIMUM_LEASE_MS = 120_000;
const MAXIMUM_STOP_TOMBSTONES = 256;
const FORCED_RESTART_COOLDOWN_MS = 30_000;

interface ActivePublisher {
  sessionId: string;
  revision: number;
  controlHash: string;
  leaseExpiresAt: number;
  abortController: AbortController;
  handle: RealtimeMediaPublisherHandle;
  unsubscribeState?: () => void;
  leaseTimer?: ReturnType<typeof setTimeout>;
  lastForcedRestartAt?: number;
  stopping: boolean;
}

export class DeviceRealtimeMediaManager {
  private readonly sources: Map<string, RealtimeMediaRuntimeSource>;
  private readonly maximumLeaseMs: number;
  private channel?: DeviceRealtimeMediaChannel;
  private channelGeneration = 0;
  private active?: ActivePublisher;
  private stopped = false;
  private controlQueue: Promise<void> = Promise.resolve();
  private readonly stopTombstones = new Map<string, { revision: number; expiresAt: number }>();
  private readonly journal?: DeviceRealtimeMediaJournal;

  constructor(
    channel: DeviceRealtimeMediaChannel | undefined,
    sources: readonly RealtimeMediaRuntimeSource[],
    private readonly logger?: LocalAgentLogger,
    maximumLeaseMs = DEFAULT_MAXIMUM_LEASE_MS,
    journalStorageDirectory?: string,
  ) {
    this.sources = new Map(sources.map(source => [source.descriptor.sourceId, source]));
    if (this.sources.size !== sources.length) throw new Error("Realtime-media source IDs must be unique");
    this.maximumLeaseMs = Math.max(10_000, Math.min(10 * 60_000, maximumLeaseMs));
    this.journal = journalStorageDirectory
      ? new DeviceRealtimeMediaJournal(journalStorageDirectory, this.maximumLeaseMs)
      : undefined;
    if (channel) this.bindChannel(channel);
  }

  bindChannel(channel: DeviceRealtimeMediaChannel): () => void {
    if (this.stopped) throw new Error("Realtime-media manager is stopped");
    const generation = ++this.channelGeneration;
    this.channel = channel;
    const isCurrent = () => this.channel === channel && this.channelGeneration === generation;
    const enqueueIfCurrent = (operation: () => Promise<void>) => {
      if (!isCurrent()) return undefined;
      return this.enqueue(async () => {
        if (isCurrent()) await operation();
      });
    };
    channel.onStart(message => enqueueIfCurrent(() => this.handleStart(message)));
    channel.onLease(message => enqueueIfCurrent(() => this.handleLease(message)));
    channel.onStop(message => enqueueIfCurrent(() => this.handleStop(message)));
    return () => {
      if (!isCurrent()) return;
      this.channel = undefined;
      this.channelGeneration += 1;
    };
  }

  async reportCurrentState(): Promise<void> {
    await this.enqueue(async () => {
      const active = this.active;
      if (!active || active.stopping) return;
      await this.sendControl(channel => channel.sendState(active.sessionId, active.revision, "live", "control_reconnected"));
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.channelGeneration += 1;
    await this.stopActive("runtime_stopped", "stopped");
    this.channel = undefined;
  }

  private async handleStart(message: RealtimeMediaStartControlMessage): Promise<void> {
    const payload = message.payload;
    this.pruneStopTombstones();
    const tombstone = this.stopTombstones.get(payload.sessionId);
    if (this.stopped
      || Date.parse(message.expiresAt) <= Date.now()
      || (tombstone && tombstone.revision >= payload.revision)
      || payload.controlHash !== hashStartControl(message)) {
      await this.sendControl(channel => channel.sendStartAcknowledgment(payload.sessionId, payload.revision, payload.controlHash, "rejected"));
      return;
    }
    if (this.active) {
      const same = this.active.sessionId === payload.sessionId
        && this.active.revision === payload.revision
        && this.active.controlHash === payload.controlHash;
      await this.sendControl(channel => channel.sendStartAcknowledgment(
        payload.sessionId,
        payload.revision,
        payload.controlHash,
        same ? "duplicate" : "conflict",
      ));
      return;
    }
    const source = this.sources.get(payload.sourceId);
    const profile = source?.descriptor.profiles.find(candidate => candidate.id === payload.profileId);
    if (!source || !profile || payload.grant.mode !== "whip") {
      await this.sendControl(channel => channel.sendStartAcknowledgment(payload.sessionId, payload.revision, payload.controlHash, "rejected"));
      return;
    }
    const leaseExpiresAt = this.requireBoundedLease(payload.leaseExpiresAt);
    if (leaseExpiresAt === undefined) {
      await this.sendControl(channel => channel.sendStartAcknowledgment(payload.sessionId, payload.revision, payload.controlHash, "rejected"));
      return;
    }
    try {
      const claim = this.journal?.claim(payload.sessionId, payload.revision, payload.controlHash) ?? "claimed";
      if (claim !== "claimed") {
        await this.sendControl(channel => channel.sendStartAcknowledgment(payload.sessionId, payload.revision, payload.controlHash, claim === "replayed" ? "rejected" : "conflict"));
        return;
      }
    } catch {
      this.logger?.warn("Realtime-media control journal was unavailable");
      await this.sendControl(channel => channel.sendStartAcknowledgment(payload.sessionId, payload.revision, payload.controlHash, "rejected"));
      return;
    }
    const abortController = new AbortController();
    await this.sendControl(channel => channel.sendState(payload.sessionId, payload.revision, "starting"));
    try {
      const handle = await source.start({
        sessionId: payload.sessionId,
        revision: payload.revision,
        sourceId: payload.sourceId,
        profile,
        grant: payload.grant,
        leaseExpiresAt: payload.leaseExpiresAt,
      }, abortController.signal);
      const active: ActivePublisher = {
        sessionId: payload.sessionId,
        revision: payload.revision,
        controlHash: payload.controlHash,
        leaseExpiresAt,
        abortController,
        handle,
        stopping: false,
      };
      this.active = active;
      active.unsubscribeState = handle.onState?.((state, reason) => {
        if (this.active !== active || active.stopping) return;
        void this.sendControl(channel => channel.sendState(active.sessionId, active.revision, state, reason));
      });
      this.scheduleLease(active);
      void handle.closed.then(result => this.handlePublisherClosed(active, result.state, result.reason));
      await this.sendControl(channel => channel.sendStartAcknowledgment(payload.sessionId, payload.revision, payload.controlHash, "accepted"));
      await this.sendControl(channel => channel.sendState(payload.sessionId, payload.revision, "live"));
    } catch (error) {
      abortController.abort();
      await this.sendControl(channel => channel.sendStartAcknowledgment(payload.sessionId, payload.revision, payload.controlHash, "rejected"));
      const reason = readPublisherFailureCode(error) ?? "publisher_start_failed";
      this.logger?.warn(`Realtime-media publisher could not start (${reason})`);
      await this.sendControl(channel => channel.sendState(payload.sessionId, payload.revision, "failed", reason));
    }
  }

  private async handleLease(message: RealtimeMediaLeaseControlMessage): Promise<void> {
    const active = this.active;
    if (!active || active.sessionId !== message.payload.sessionId || message.payload.revision < active.revision) return;
    if (Date.parse(message.expiresAt) <= Date.now()) return;
    const leaseExpiresAt = this.requireBoundedLease(message.payload.leaseExpiresAt);
    if (leaseExpiresAt === undefined) {
      await this.stopActive("lease_invalid", "expired");
      return;
    }
    active.revision = message.payload.revision;
    active.leaseExpiresAt = leaseExpiresAt;
    active.handle.renewLease?.(message.payload.leaseExpiresAt);
    this.scheduleLease(active);
    if (message.payload.restartPublisher && active.handle.restart) {
      const now = Date.now();
      if (!active.lastForcedRestartAt || now - active.lastForcedRestartAt >= FORCED_RESTART_COOLDOWN_MS) {
        active.lastForcedRestartAt = now;
        await this.sendControl(channel => channel.sendState(active.sessionId, active.revision, "reconnecting", "provider_reconciliation"));
        await active.handle.restart("provider_reconciliation").catch(() => undefined);
      }
    }
  }

  private async handleStop(message: RealtimeMediaStopControlMessage): Promise<void> {
    const active = this.active;
    if (!active) {
      this.rememberStop(message.payload.sessionId, message.payload.revision);
      await this.sendControl(channel => channel.sendStopAcknowledgment(message.payload.sessionId, message.payload.revision, "duplicate"));
      return;
    }
    if (active.sessionId !== message.payload.sessionId || message.payload.revision < active.revision) {
      await this.sendControl(channel => channel.sendStopAcknowledgment(message.payload.sessionId, message.payload.revision, "conflict"));
      return;
    }
    active.revision = message.payload.revision;
    this.rememberStop(message.payload.sessionId, message.payload.revision);
    await this.stopActive(message.payload.reason ?? "requested", "stopped");
    await this.sendControl(channel => channel.sendStopAcknowledgment(message.payload.sessionId, message.payload.revision, "accepted"));
  }

  private requireBoundedLease(value: string): number | undefined {
    const expiresAt = Date.parse(value);
    const remaining = expiresAt - Date.now();
    if (!Number.isFinite(expiresAt) || remaining <= 0 || remaining > this.maximumLeaseMs) return undefined;
    return expiresAt;
  }

  private scheduleLease(active: ActivePublisher): void {
    if (active.leaseTimer) clearTimeout(active.leaseTimer);
    active.leaseTimer = setTimeout(() => {
      void this.stopActive("lease_expired", "expired");
    }, Math.max(1, active.leaseExpiresAt - Date.now()));
    active.leaseTimer.unref();
  }

  private async stopActive(reason: string, terminalState: "stopped" | "expired"): Promise<void> {
    const active = this.active;
    if (!active || active.stopping) return;
    active.stopping = true;
    if (active.leaseTimer) clearTimeout(active.leaseTimer);
    active.unsubscribeState?.();
    active.abortController.abort(new Error(reason));
    await this.sendControl(channel => channel.sendState(active.sessionId, active.revision, "stopping", reason));
    try {
      await active.handle.stop(reason);
    } catch {
      this.logger?.warn("Realtime-media publisher cleanup failed");
    }
    if (this.active === active) this.active = undefined;
    await this.sendControl(channel => channel.sendState(active.sessionId, active.revision, terminalState, reason));
  }

  private async handlePublisherClosed(
    active: ActivePublisher,
    state: "stopped" | "failed" | "expired",
    reason?: string,
  ): Promise<void> {
    if (this.active !== active || active.stopping) return;
    if (active.leaseTimer) clearTimeout(active.leaseTimer);
    active.unsubscribeState?.();
    this.active = undefined;
    await this.sendControl(channel => channel.sendState(active.sessionId, active.revision, state, reason));
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const queued = this.controlQueue.then(operation, operation);
    this.controlQueue = queued.catch(() => undefined);
    return queued;
  }

  private async sendControl(operation: (channel: DeviceRealtimeMediaChannel) => Promise<void>): Promise<void> {
    const channel = this.channel;
    if (!channel) return;
    try {
      await operation(channel);
    } catch {
      // The backend retries unacknowledged controls after transport recovery.
    }
  }

  private rememberStop(sessionId: string, revision: number): void {
    this.pruneStopTombstones();
    this.stopTombstones.set(sessionId, {
      revision,
      expiresAt: Date.now() + this.maximumLeaseMs,
    });
    try {
      this.journal?.rememberStop(sessionId, revision);
    } catch {
      this.logger?.warn("Realtime-media stop journal was unavailable");
    }
    while (this.stopTombstones.size > MAXIMUM_STOP_TOMBSTONES) {
      const oldest = this.stopTombstones.keys().next().value as string | undefined;
      if (!oldest) break;
      this.stopTombstones.delete(oldest);
    }
  }

  private pruneStopTombstones(): void {
    const now = Date.now();
    for (const [sessionId, tombstone] of this.stopTombstones) {
      if (tombstone.expiresAt <= now) this.stopTombstones.delete(sessionId);
    }
  }
}

const PUBLISHER_FAILURE_CODES = new Set<string>([
  "realtime_media_dependency_missing",
  "realtime_media_camera_unavailable",
  "realtime_media_publisher_pipe_unavailable",
  "realtime_media_publisher_start_timeout",
  "realtime_media_publisher_start_failed",
]);

function readPublisherFailureCode(error: unknown): string | undefined {
  if (error instanceof RealtimeMediaPublisherError) return error.code;
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && PUBLISHER_FAILURE_CODES.has(code) ? code : undefined;
}

function hashStartControl(message: RealtimeMediaStartControlMessage): string {
  return createHash("sha256").update(canonicalizeRealtimeMediaStart(message.payload)).digest("hex");
}
