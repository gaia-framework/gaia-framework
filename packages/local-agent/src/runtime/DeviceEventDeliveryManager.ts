import fs from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import type {
  DeviceEventAcknowledgment,
  DeviceEventDeliveryController,
  DeviceEventDeliveryHealth,
  DeviceEventDeliveryMode,
  DeviceEventDeliveryMetric,
  DeviceEventDeliveryReceipt,
  DeviceEventDescriptor,
  DeviceEventEnvelope,
  DeviceEventInput,
  LocalAgentLogger,
} from "./types.js";

const MAXIMUM_EVENT_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAXIMUM_PENDING_EVENTS = 1_000;
const DEFAULT_MAXIMUM_PENDING_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAXIMUM_LATEST_STREAMS = 256;
const DEFAULT_ACKNOWLEDGMENT_TIMEOUT_MS = 10_000;
const DEFAULT_MAXIMUM_RETRY_DELAY_MS = 30_000;
const MAXIMUM_STREAM_KEY_LENGTH = 160;

interface PendingEvent {
  envelope: DeviceEventEnvelope;
  bytes: number;
  filePath?: string;
  attempt: number;
  timer?: ReturnType<typeof setTimeout>;
  sending?: AbortController;
  queuedReplacement?: PendingEvent;
}

export interface DeviceEventDeliveryManagerOptions {
  descriptors?: DeviceEventDescriptor[];
  storageDirectory?: string;
  maximumPendingEvents?: number;
  maximumPendingBytes?: number;
  maximumLatestStateStreams?: number;
  acknowledgmentTimeoutMs?: number;
  maximumRetryDelayMs?: number;
  logger?: LocalAgentLogger;
  onFailure?: (
    reason: "overflow" | "corrupt_record" | "descriptor_removed" | "delivery_rejected" | "storage_failure",
    sourceEventId?: string,
  ) => void;
  onMetric?: (metric: DeviceEventDeliveryMetric, value: number) => void;
}

export class DeviceEventDeliveryManager implements DeviceEventDeliveryController {
  private descriptors = new Map<string, DeviceEventDescriptor>();
  private readonly durable = new Map<string, PendingEvent>();
  private readonly latest = new Map<string, PendingEvent>();
  private readonly acknowledgmentWaiters = new Map<string, (status: DeviceEventAcknowledgment["status"]) => void>();
  private send?: (event: DeviceEventEnvelope, signal: AbortSignal) => boolean | Promise<boolean>;
  private overflowed = false;
  private stopped = false;
  private readonly storageDirectory?: string;
  private readonly maximumPendingEvents: number;
  private readonly maximumPendingBytes: number;
  private readonly maximumLatestStateStreams: number;
  private readonly acknowledgmentTimeoutMs: number;
  private readonly maximumRetryDelayMs: number;

  constructor(private readonly options: DeviceEventDeliveryManagerOptions) {
    this.storageDirectory = options.storageDirectory ? path.resolve(options.storageDirectory) : undefined;
    this.maximumPendingEvents = boundInteger(options.maximumPendingEvents, DEFAULT_MAXIMUM_PENDING_EVENTS, 1, 10_000);
    this.maximumPendingBytes = boundInteger(options.maximumPendingBytes, DEFAULT_MAXIMUM_PENDING_BYTES, 1_024, 128 * 1024 * 1024);
    this.maximumLatestStateStreams = boundInteger(options.maximumLatestStateStreams, DEFAULT_MAXIMUM_LATEST_STREAMS, 1, 4_096);
    this.acknowledgmentTimeoutMs = boundInteger(options.acknowledgmentTimeoutMs, DEFAULT_ACKNOWLEDGMENT_TIMEOUT_MS, 100, 60_000);
    this.maximumRetryDelayMs = boundInteger(options.maximumRetryDelayMs, DEFAULT_MAXIMUM_RETRY_DELAY_MS, 1_000, 5 * 60_000);
    this.updateDescriptors(options.descriptors);
    this.loadDurableRecords();
  }

  get requiresAcknowledgments(): boolean {
    return [...this.descriptors.values()].some(descriptor => descriptor.delivery?.mode !== undefined && descriptor.delivery.mode !== "best_effort");
  }

  emit(input: DeviceEventInput): boolean {
    if (this.stopped) return false;
    const event = normalizeIdentifier(input.event, "event", 160);
    const descriptor = this.descriptors.get(event);
    if (this.descriptors.size > 0 && !descriptor) return false;
    const mode = descriptor?.delivery?.mode ?? "best_effort";
    const occurredAt = normalizeOccurredAt(input.occurredAt);
    const streamKey = normalizeStreamKey(input.streamKey);
    const envelope: DeviceEventEnvelope = {
      sourceEventId: normalizeSourceEventId(input.sourceEventId),
      event,
      payload: normalizeJsonPayload(input.payload),
      severity: input.severity ?? "info",
      occurredAt,
      ...(streamKey ? { streamKey } : {}),
      deliveryMode: mode,
    };

    if (mode === "best_effort") {
      return this.sendBestEffort(envelope);
    }
    if (this.isExpired(envelope, descriptor)) return false;
    return mode === "latest_state"
      ? this.enqueueLatest(envelope)
      : this.enqueueDurable(envelope);
  }

  emitTracked(input: DeviceEventInput): DeviceEventDeliveryReceipt {
    const sourceEventId = normalizeSourceEventId(input.sourceEventId);
    const event = normalizeIdentifier(input.event, "event", 160);
    const mode = this.descriptors.get(event)?.delivery?.mode ?? "best_effort";
    let resolveAcknowledgment!: (status: DeviceEventAcknowledgment["status"]) => void;
    const acknowledgment = new Promise<DeviceEventAcknowledgment["status"]>(resolve => {
      resolveAcknowledgment = resolve;
    });
    this.acknowledgmentWaiters.set(sourceEventId, resolveAcknowledgment);
    const queued = this.emit({ ...input, event, sourceEventId });
    if (mode === "best_effort") {
      this.resolveAcknowledgment(sourceEventId, queued ? "accepted" : "rejected");
    } else if (!queued) {
      this.resolveAcknowledgment(sourceEventId, "rejected");
    }
    return { sourceEventId, queued, acknowledgment };
  }

  connect(send: (event: DeviceEventEnvelope, signal: AbortSignal) => boolean | Promise<boolean>): void {
    this.send = send;
    this.flush();
  }

  disconnect(): void {
    this.send = undefined;
    for (const pending of this.getPendingEvents()) {
      this.clearTimer(pending);
      this.abortSend(pending);
    }
  }

  acknowledge(ack: DeviceEventAcknowledgment): void {
    if (!ack || typeof ack !== "object" || !isUuid(ack.sourceEventId)) return;
    if (!["accepted", "duplicate", "expired", "rejected"].includes(ack.status)) return;
    const pending = this.durable.get(ack.sourceEventId) ?? [...this.latest.values()].find(item => item.envelope.sourceEventId === ack.sourceEventId);
    if (!pending) return;
    this.clearTimer(pending);
    if (ack.status === "accepted" || ack.status === "duplicate") {
      this.recordMetric("acknowledged");
      this.complete(pending, ack.status);
      return;
    }
    this.recordMetric(ack.status === "expired" ? "expired" : "rejected");
    this.complete(pending, ack.status);
    this.options.onFailure?.("delivery_rejected", ack.sourceEventId);
  }

  updateDescriptors(descriptors?: DeviceEventDescriptor[]): void {
    const normalized = validateDeviceEventDescriptors(descriptors);
    this.descriptors = new Map(normalized.map(descriptor => [descriptor.event, descriptor]));
    for (const pending of [...this.latest.values(), ...this.durable.values()]) {
      const descriptor = this.descriptors.get(pending.envelope.event);
      if (!descriptor || descriptor.delivery?.mode !== pending.envelope.deliveryMode) {
        if (pending.queuedReplacement) {
          this.resolveAcknowledgment(pending.queuedReplacement.envelope.sourceEventId, "rejected");
          pending.queuedReplacement = undefined;
        }
        this.complete(pending, "rejected");
        this.options.onFailure?.("descriptor_removed", pending.envelope.sourceEventId);
      }
    }
  }

  getHealth(): DeviceEventDeliveryHealth {
    const pending = this.getPendingEvents();
    const oldest = pending.reduce<number | undefined>((value, item) => {
      const age = Math.max(0, Date.now() - Date.parse(item.envelope.occurredAt));
      return value === undefined ? age : Math.max(value, age);
    }, undefined);
    return {
      pendingCount: pending.length,
      pendingBytes: pending.reduce((sum, item) => sum + item.bytes, 0),
      ...(oldest === undefined ? {} : { oldestPendingAgeMs: oldest }),
      overflowed: this.overflowed,
    };
  }

  stop(): void {
    this.stopped = true;
    this.disconnect();
    for (const sourceEventId of this.acknowledgmentWaiters.keys()) {
      this.resolveAcknowledgment(sourceEventId, "rejected");
    }
  }

  private enqueueLatest(envelope: DeviceEventEnvelope): boolean {
    const key = `${envelope.event}\u0000${envelope.streamKey ?? "default"}`;
    const previous = this.latest.get(key);
    if (!previous && this.latest.size >= this.maximumLatestStateStreams) {
      this.overflowed = true;
      this.recordMetric("overflowed");
      this.options.onFailure?.("overflow", envelope.sourceEventId);
      return false;
    }
    const pending = createPending(envelope);
    const replacedBytes = previous?.attempt
      ? previous.queuedReplacement?.bytes ?? 0
      : previous?.bytes ?? 0;
    const pendingBytes = this.getHealth().pendingBytes - replacedBytes + pending.bytes;
    if (pendingBytes > this.maximumPendingBytes) {
      this.overflowed = true;
      this.recordMetric("overflowed");
      this.options.onFailure?.("overflow", envelope.sourceEventId);
      return false;
    }
    if (previous?.sending) {
      this.abortSend(previous);
      this.resolveAcknowledgment(previous.envelope.sourceEventId, "expired");
      if (previous.queuedReplacement) {
        this.resolveAcknowledgment(previous.queuedReplacement.envelope.sourceEventId, "expired");
      }
      this.latest.set(key, pending);
      this.recordMetric("queued");
      this.trySend(pending);
      return true;
    }
    if (previous?.attempt) {
      if (previous.queuedReplacement) {
        this.resolveAcknowledgment(previous.queuedReplacement.envelope.sourceEventId, "expired");
      }
      previous.queuedReplacement = pending;
      this.recordMetric("queued");
      return true;
    }
    if (previous) {
      this.clearTimer(previous);
      this.resolveAcknowledgment(previous.envelope.sourceEventId, "expired");
    }
    this.latest.set(key, pending);
    this.recordMetric("queued");
    this.trySend(pending);
    return true;
  }

  private enqueueDurable(envelope: DeviceEventEnvelope): boolean {
    if (!this.storageDirectory) {
      this.options.logger?.warn("Reliable device event rejected because no durable event storage directory is configured.");
      return false;
    }
    this.removeExpired();
    const pending = createPending(envelope);
    const health = this.getHealth();
    if (this.durable.size >= this.maximumPendingEvents || health.pendingBytes + pending.bytes > this.maximumPendingBytes) {
      this.overflowed = true;
      this.recordMetric("overflowed");
      this.options.onFailure?.("overflow", envelope.sourceEventId);
      return false;
    }
    try {
      pending.filePath = this.persist(envelope);
    } catch {
      this.options.logger?.warn("Reliable device event rejected because its durable record could not be written.");
      this.options.onFailure?.("storage_failure", envelope.sourceEventId);
      return false;
    }
    this.durable.set(envelope.sourceEventId, pending);
    this.recordMetric("queued");
    this.trySend(pending);
    return true;
  }

  private flush(): void {
    this.removeExpired();
    for (const pending of this.latest.values()) this.trySend(pending);
    for (const pending of this.durable.values()) this.trySend(pending);
  }

  private trySend(pending: PendingEvent): void {
    if (this.isExpired(pending.envelope, this.descriptors.get(pending.envelope.event))) {
      this.recordMetric("expired");
      this.complete(pending, "expired");
      return;
    }
    if (!this.send || pending.sending) return;
    const controller = new AbortController();
    pending.sending = controller;
    let result: boolean | Promise<boolean>;
    try {
      result = this.send(pending.envelope, controller.signal);
    } catch {
      pending.sending = undefined;
      return;
    }
    if (typeof result === "boolean") {
      pending.sending = undefined;
      if (result) this.markSent(pending);
      return;
    }
    void result.then(sent => {
      if (pending.sending !== controller) return;
      pending.sending = undefined;
      if (sent) this.markSent(pending);
    }).catch(() => {
      if (pending.sending === controller) pending.sending = undefined;
    });
  }

  private markSent(pending: PendingEvent): void {
    if (pending.attempt > 0) this.recordMetric("resent");
    pending.attempt += 1;
    this.clearTimer(pending);
    const retryDelay = Math.min(this.maximumRetryDelayMs, this.acknowledgmentTimeoutMs * 2 ** Math.max(0, pending.attempt - 1));
    pending.timer = setTimeout(() => this.trySend(pending), retryDelay);
  }

  private complete(pending: PendingEvent, status?: DeviceEventAcknowledgment["status"]): void {
    this.clearTimer(pending);
    this.abortSend(pending);
    this.durable.delete(pending.envelope.sourceEventId);
    let replacement: PendingEvent | undefined;
    for (const [key, value] of this.latest) {
      if (value !== pending) continue;
      replacement = pending.queuedReplacement;
      pending.queuedReplacement = undefined;
      this.latest.delete(key);
      if (replacement) this.latest.set(key, replacement);
      break;
    }
    if (pending.filePath) {
      try { fs.unlinkSync(pending.filePath); } catch (error: any) {
        if (error?.code !== "ENOENT") this.options.logger?.warn(`Unable to remove acknowledged device event record ${pending.envelope.sourceEventId}.`);
      }
    }
    if (status) this.resolveAcknowledgment(pending.envelope.sourceEventId, status);
    if (replacement) this.trySend(replacement);
    if (this.durable.size < this.maximumPendingEvents && this.getHealth().pendingBytes < this.maximumPendingBytes) this.overflowed = false;
  }

  private removeExpired(): void {
    for (const pending of this.durable.values()) {
      if (this.isExpired(pending.envelope, this.descriptors.get(pending.envelope.event))) {
        this.recordMetric("expired");
        this.complete(pending, "expired");
      }
    }
    for (const [key] of this.latest) {
      let pending = this.latest.get(key);
      while (pending) {
        const replacement = pending.queuedReplacement;
        if (replacement && this.isExpired(replacement.envelope, this.descriptors.get(replacement.envelope.event))) {
          pending.queuedReplacement = undefined;
          this.recordMetric("expired");
          this.resolveAcknowledgment(replacement.envelope.sourceEventId, "expired");
        }
        if (!this.isExpired(pending.envelope, this.descriptors.get(pending.envelope.event))) break;
        this.recordMetric("expired");
        this.complete(pending, "expired");
        pending = this.latest.get(key);
      }
    }
  }

  private isExpired(envelope: DeviceEventEnvelope, descriptor?: DeviceEventDescriptor): boolean {
    const maximumAgeMs = descriptor?.delivery?.maximumAgeMs;
    return maximumAgeMs !== undefined && Date.now() - Date.parse(envelope.occurredAt) > maximumAgeMs;
  }

  private persist(envelope: DeviceEventEnvelope): string {
    const directory = this.storageDirectory as string;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
    const target = path.join(directory, `${envelope.sourceEventId}.json`);
    const temporary = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(envelope)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    fs.chmodSync(temporary, 0o600);
    fs.renameSync(temporary, target);
    fs.chmodSync(target, 0o600);
    return target;
  }

  private loadDurableRecords(): void {
    if (!this.storageDirectory || !fs.existsSync(this.storageDirectory)) return;
    fs.chmodSync(this.storageDirectory, 0o700);
    this.removeAtomicWriteTemporaryRecords();
    const recordNames = fs.readdirSync(this.storageDirectory).filter(name => name.endsWith(".json"));
    this.assertOutboxWithinBounds(recordNames);
    for (const name of recordNames) this.loadDurableRecord(name);
    this.removeExpired();
  }

  private removeAtomicWriteTemporaryRecords(): void {
    const directory = this.storageDirectory as string;
    for (const name of fs.readdirSync(directory).filter(isAtomicWriteTemporaryRecord)) {
      try { fs.unlinkSync(path.join(directory, name)); } catch { /* owner can retry cleanup */ }
    }
  }

  private assertOutboxWithinBounds(recordNames: string[]): void {
    if (recordNames.length > this.maximumPendingEvents) {
      throw new Error("Durable device event outbox exceeds the configured event limit");
    }
    const outboxBytes = recordNames.reduce(
      (total, name) => total + fs.statSync(path.join(this.storageDirectory as string, name)).size,
      0,
    );
    if (outboxBytes > this.maximumPendingBytes) {
      throw new Error("Durable device event outbox exceeds the configured byte limit");
    }
  }

  private loadDurableRecord(name: string): void {
    const filePath = path.join(this.storageDirectory as string, name);
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as DeviceEventEnvelope;
      validateStoredEnvelope(parsed);
      if (this.descriptors.get(parsed.event)?.delivery?.mode !== "durable_event") {
        this.removeUnavailableDescriptorRecord(filePath, parsed.sourceEventId);
        return;
      }
      const pending = createPending(parsed);
      pending.filePath = filePath;
      fs.chmodSync(filePath, 0o600);
      this.durable.set(parsed.sourceEventId, pending);
    } catch {
      try { fs.unlinkSync(filePath); } catch { /* bounded cleanup only */ }
      this.options.onFailure?.("corrupt_record");
      this.options.logger?.warn("Removed one malformed durable device event record.");
    }
  }

  private removeUnavailableDescriptorRecord(filePath: string, sourceEventId: string): void {
    fs.unlinkSync(filePath);
    this.options.onFailure?.("descriptor_removed", sourceEventId);
    this.options.logger?.warn("Removed one durable device event record for an unavailable descriptor.");
  }

  private clearTimer(pending: PendingEvent): void {
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = undefined;
  }

  private recordMetric(metric: DeviceEventDeliveryMetric): void {
    try {
      this.options.onMetric?.(metric, 1);
    } catch {
      // Metrics must never change delivery behavior.
    }
  }

  private abortSend(pending: PendingEvent): void {
    pending.sending?.abort(new Error("Device event publication was superseded"));
    pending.sending = undefined;
  }

  private sendBestEffort(envelope: DeviceEventEnvelope): boolean {
    if (!this.send) return false;
    const controller = new AbortController();
    try {
      const result = this.send(envelope, controller.signal);
      if (typeof result !== "boolean") void result.catch(() => undefined);
      return typeof result === "boolean" ? result : true;
    } catch {
      return false;
    }
  }

  private getPendingEvents(): PendingEvent[] {
    const latest = [...this.latest.values()].flatMap(pending => pending.queuedReplacement
      ? [pending, pending.queuedReplacement]
      : [pending]);
    return [...this.durable.values(), ...latest];
  }

  private resolveAcknowledgment(sourceEventId: string, status: DeviceEventAcknowledgment["status"]): void {
    const resolve = this.acknowledgmentWaiters.get(sourceEventId);
    if (!resolve) return;
    this.acknowledgmentWaiters.delete(sourceEventId);
    resolve(status);
  }
}

export function validateDeviceEventDescriptors(descriptors?: DeviceEventDescriptor[]): DeviceEventDescriptor[] {
  if (!descriptors) return [];
  const result: DeviceEventDescriptor[] = [];
  const seen = new Set<string>();
  for (const descriptor of descriptors) {
    const normalized = validateDeviceEventDescriptor(descriptor);
    const event = normalized.event;
    if (seen.has(event)) throw new Error(`Duplicate device event descriptor: ${event}`);
    seen.add(event);
    result.push(normalized);
  }
  return result;
}

function validateDeviceEventDescriptor(descriptor: DeviceEventDescriptor): DeviceEventDescriptor {
  const allowedKeys = new Set(["event", "capability", "capabilityLabel", "label", "delivery"]);
  if (Object.keys(descriptor).some(key => !allowedKeys.has(key))) {
    throw new Error("Device event descriptor contains an unknown field");
  }
  const event = normalizeIdentifier(descriptor.event, "event", 160);
  return {
    event,
    capability: normalizeIdentifier(descriptor.capability, "capability", 80),
    capabilityLabel: normalizeIdentifier(descriptor.capabilityLabel, "capabilityLabel", 120),
    label: normalizeIdentifier(descriptor.label, "label", 160),
    ...normalizeDeliveryPolicy(descriptor.delivery, event),
  };
}

function normalizeDeliveryPolicy(
  delivery: DeviceEventDescriptor["delivery"],
  event: string,
): Pick<DeviceEventDescriptor, "delivery"> {
  if (!delivery) return {};
  const mode = delivery.mode ?? "best_effort";
  if (!(["best_effort", "latest_state", "durable_event"] as DeviceEventDeliveryMode[]).includes(mode)) {
    throw new Error(`Invalid delivery mode for ${event}`);
  }
  const maximumAgeMs = delivery.maximumAgeMs;
  if (mode === "best_effort") {
    if (maximumAgeMs !== undefined) throw new Error(`Best-effort device event ${event} cannot define maximumAgeMs`);
    return { delivery: { mode } };
  }
  if (!Number.isInteger(maximumAgeMs) || (maximumAgeMs as number) < 1_000 || (maximumAgeMs as number) > MAXIMUM_EVENT_AGE_MS) {
    throw new Error(`Reliable device event ${event} requires maximumAgeMs between 1000 and ${MAXIMUM_EVENT_AGE_MS}`);
  }
  return { delivery: { mode, maximumAgeMs: maximumAgeMs as number } };
}

function createPending(envelope: DeviceEventEnvelope): PendingEvent {
  return { envelope, bytes: Buffer.byteLength(JSON.stringify(envelope), "utf8"), attempt: 0 };
}

function normalizeIdentifier(value: unknown, label: string, maximumLength: number): string {
  if (typeof value !== "string") throw new Error(`Device event ${label} must be a string`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maximumLength || /[\u0000-\u001f\u007f]/.test(normalized)) throw new Error(`Device event ${label} is invalid`);
  return normalized;
}

function normalizeStreamKey(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return normalizeIdentifier(value, "streamKey", MAXIMUM_STREAM_KEY_LENGTH);
}

function normalizeOccurredAt(value?: string | Date): string {
  let date = new Date();
  if (value instanceof Date) date = value;
  else if (value) date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("Device event occurredAt is invalid");
  return date.toISOString();
}

function normalizeJsonPayload(value: unknown): unknown {
  if (value === undefined) return undefined;
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new Error("Device event payload must be JSON serializable");
  }
  if (serialized === undefined) throw new Error("Device event payload must be JSON serializable");
  return JSON.parse(serialized);
}

function validateStoredEnvelope(value: DeviceEventEnvelope): void {
  const allowedKeys = new Set(["sourceEventId", "event", "payload", "severity", "occurredAt", "streamKey", "deliveryMode"]);
  if (!value || typeof value !== "object" || Object.keys(value).some(key => !allowedKeys.has(key))) throw new Error("invalid record");
  if (!isUuid(value.sourceEventId)) throw new Error("invalid source id");
  normalizeIdentifier(value.event, "event", 160);
  normalizeOccurredAt(value.occurredAt);
  normalizeStreamKey(value.streamKey);
  if (!(["info", "warn", "error"] as string[]).includes(value.severity)) throw new Error("invalid severity");
  if (value.deliveryMode !== "durable_event") throw new Error("invalid mode");
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function normalizeSourceEventId(value: unknown): string {
  if (value === undefined) return randomUUID();
  if (!isUuid(value)) throw new Error("Device event sourceEventId is invalid");
  return value;
}

function isAtomicWriteTemporaryRecord(name: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json\.\d+\.[0-9a-f]{12}\.tmp$/i.test(name);
}

function boundInteger(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  return Number.isInteger(value) ? Math.max(minimum, Math.min(maximum, value as number)) : fallback;
}
