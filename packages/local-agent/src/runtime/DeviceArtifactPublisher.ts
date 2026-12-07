import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type {
  ActionArtifactPublisher,
  PublishActionArtifactInput,
  PublishedActionArtifact,
} from "@gaia-framework/action-executor-core";
import {
  encodeArtifactChunkFrame,
  validateProtocolId,
  type DeviceArtifactControlMessage,
} from "@gaia-framework/connected-device-protocol";
import type { DeviceArtifactChannel } from "../transport/ConnectedDeviceRuntimeTransport.js";

const RECORD_VERSION = 1;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PURPOSE_PATTERN = /^[a-z][a-z0-9_.-]{0,79}$/;
const CONTENT_TYPE_PATTERN = /^[\x21-\x7e]{1,160}$/;

export interface DeviceArtifactPublisherOptions {
  channel: DeviceArtifactChannel;
  storageDirectory?: string;
  inlineThresholdBytes?: number;
  chunkBytes?: number;
  acknowledgmentTimeoutMs?: number;
  maximumArtifactBytes?: number;
  maximumPendingTransfers?: number;
  maximumReconnectAttempts?: number;
  reconnectDelayMs?: number;
  onWarning?: (category: "corrupt_record" | "resume_failed" | "storage_failure", transferId?: string) => void;
}

interface StoredArtifactRecord {
  version: 1;
  transferId: string;
  purpose: string;
  contentType: string;
  size: number;
  sha256: string;
  parent: { type: "command" | "event"; id: string };
  createdAt: string;
}

interface ArtifactSource {
  data?: Uint8Array;
  filePath?: string;
}

export class DeviceArtifactPublisher implements ActionArtifactPublisher {
  private readonly waiters = new Map<string, Set<(message: DeviceArtifactControlMessage) => void>>();
  private readonly activeTransfers = new Map<string, Promise<PublishedActionArtifact>>();
  private readonly storageDirectory?: string;
  private negotiatedChunkBytes?: number;

  constructor(private readonly options: DeviceArtifactPublisherOptions) {
    this.storageDirectory = options.storageDirectory ? path.resolve(options.storageDirectory) : undefined;
    if (this.storageDirectory) ensurePrivateDirectory(this.storageDirectory);
    options.channel.onControl(message => {
      this.waiters.get(message.payload.transferId)?.forEach(resolve => resolve(message));
    });
  }

  async publish(input: PublishActionArtifactInput): Promise<PublishedActionArtifact> {
    this.validate(input);
    if (!input.parent) throw new Error("Artifact parent is required");
    const transferId = randomUUID();
    const record: StoredArtifactRecord = {
      version: RECORD_VERSION,
      transferId,
      purpose: input.purpose,
      contentType: input.contentType,
      size: input.size,
      sha256: input.sha256.toLowerCase(),
      parent: input.parent,
      createdAt: new Date().toISOString(),
    };
    const source = this.storageDirectory
      ? await this.persist(transferId, input.data, record)
      : { data: await this.collect(input.data, input.size) };
    if (await this.sourceHash(source) !== record.sha256) {
      this.removePersisted(transferId);
      throw new Error("Artifact SHA-256 does not match its content");
    }
    return this.runTransfer(record, source, input.signal);
  }

  async resumePending(): Promise<number> {
    if (!this.storageDirectory) return 0;
    const records = this.loadRecords();
    const settled = await Promise.allSettled(records.map(record => this.runTransfer(record, {
      filePath: this.dataPath(record.transferId),
    })));
    settled.forEach((result, index) => {
      if (result.status === "rejected") this.options.onWarning?.("resume_failed", records[index]?.transferId);
    });
    return settled.filter(result => result.status === "fulfilled").length;
  }

  setMaximumChunkBytes(maximumChunkBytes: number): void {
    if (!Number.isSafeInteger(maximumChunkBytes) || maximumChunkBytes < 4_096 || maximumChunkBytes > 1024 * 1024) {
      throw new Error("Negotiated artifact chunk limit is invalid");
    }
    this.negotiatedChunkBytes = maximumChunkBytes;
  }

  private runTransfer(
    record: StoredArtifactRecord,
    source: ArtifactSource,
    signal?: AbortSignal,
  ): Promise<PublishedActionArtifact> {
    const active = this.activeTransfers.get(record.transferId);
    if (active) return active;
    const operation = this.transfer(record, source, signal)
      .then(result => {
        this.removePersisted(record.transferId);
        return result;
      })
      .catch(async error => {
        if (error instanceof ArtifactTransferCanceledError) {
          await this.cancelRemoteTransfer(record.transferId);
          this.removePersisted(record.transferId);
        } else if (error instanceof ArtifactTransferRejectedError) {
          this.removePersisted(record.transferId);
        }
        throw error;
      })
      .finally(() => this.activeTransfers.delete(record.transferId));
    this.activeTransfers.set(record.transferId, operation);
    return operation;
  }

  private async transfer(
    record: StoredArtifactRecord,
    source: ArtifactSource,
    signal?: AbortSignal,
  ): Promise<PublishedActionArtifact> {
    throwIfArtifactCanceled(signal);
    let state = await this.startOrResume(record, signal);
    const chunkBytes = this.chunkBytesFor(record.size);
    while (true) {
      await this.sendRemainingChunks(record, source, state, chunkBytes, signal);
      const completion = await this.completeOrResume(record, signal);
      if (completion.kind === "committed") return completion.artifact;
      state = completion.state;
    }
  }

  private async sendRemainingChunks(
    record: StoredArtifactRecord,
    source: ArtifactSource,
    initialState: DeviceArtifactControlMessage,
    chunkBytes: number,
    signal?: AbortSignal,
  ): Promise<void> {
    let state = initialState;
    let sequence = numberField(state, "nextSequence") ?? 0;
    let offset = numberField(state, "receivedBytes") ?? 0;
    while (offset < record.size) {
      throwIfArtifactCanceled(signal);
      const bytes = this.readChunk(source, offset, Math.min(chunkBytes, record.size - offset));
      try {
        const acknowledgment = await this.sendChunk(record.transferId, sequence, offset, bytes, signal);
        state = acknowledgment;
        sequence = numberField(acknowledgment, "nextSequence") ?? sequence + 1;
        offset = numberField(acknowledgment, "receivedBytes") ?? offset + bytes.length;
      } catch (error) {
        rethrowTerminalArtifactError(error);
        state = await this.startOrResume(record, signal);
        sequence = numberField(state, "nextSequence") ?? 0;
        offset = numberField(state, "receivedBytes") ?? 0;
      }
    }
  }

  private async sendChunk(
    transferId: string,
    sequence: number,
    offset: number,
    bytes: Uint8Array,
    signal?: AbortSignal,
  ): Promise<DeviceArtifactControlMessage> {
    const frame = encodeArtifactChunkFrame({
      transferId,
      sequence,
      offset,
      sha256: await sha256Hex(bytes),
      bytes,
    });
    const acknowledgment = await this.sendAndWait(transferId, ["chunk_ack", "resume", "rejected"], () =>
      this.options.channel.sendChunk(frame, transferId, sequence), signal);
    if (acknowledgment.payload.status === "rejected") {
      throw new ArtifactTransferRejectedError(this.safeReason(acknowledgment));
    }
    return acknowledgment;
  }

  private async completeOrResume(
    record: StoredArtifactRecord,
    signal?: AbortSignal,
  ): Promise<{ kind: "committed"; artifact: PublishedActionArtifact } | { kind: "resume"; state: DeviceArtifactControlMessage }> {
    try {
      throwIfArtifactCanceled(signal);
      const complete = await this.sendAndWait(record.transferId, ["committed", "resume", "rejected"], () =>
        this.options.channel.sendControl({
          type: "artifact_complete",
          messageId: randomUUID(),
          sentAt: new Date().toISOString(),
          payload: { transferId: record.transferId },
        }), signal);
      if (complete.payload.status === "rejected") throw new ArtifactTransferRejectedError(this.safeReason(complete));
      if (complete.payload.status === "resume") return { kind: "resume", state: complete };
      return { kind: "committed", artifact: this.committedArtifact(complete, record) };
    } catch (error) {
      rethrowTerminalArtifactError(error);
      return { kind: "resume", state: await this.startOrResume(record, signal) };
    }
  }

  private committedArtifact(message: DeviceArtifactControlMessage, record: StoredArtifactRecord): PublishedActionArtifact {
    const mediaId = stringField(message, "mediaId");
    if (!mediaId) throw new Error("Artifact commit did not return a Media identifier");
    return {
      mediaId,
      contentType: stringField(message, "contentType") ?? record.contentType,
      size: numberField(message, "size") ?? record.size,
    };
  }

  private async startOrResume(
    record: StoredArtifactRecord,
    signal?: AbortSignal,
  ): Promise<DeviceArtifactControlMessage> {
    const attempts = this.options.maximumReconnectAttempts ?? 12;
    let lastError: unknown;
    for (let attempt = 0; attempt <= attempts; attempt += 1) {
      throwIfArtifactCanceled(signal);
      try {
        const response = await this.sendAndWait(record.transferId, ["accept", "resume", "rejected"], () =>
          this.options.channel.sendControl({
            type: "artifact_start",
            messageId: randomUUID(),
            sentAt: new Date().toISOString(),
            payload: {
              transferId: record.transferId,
              purpose: record.purpose,
              contentType: record.contentType,
              size: record.size,
              sha256: record.sha256,
              parent: record.parent,
            },
          }), signal);
        if (response.payload.status === "rejected") throw new ArtifactTransferRejectedError(this.safeReason(response));
        return response;
      } catch (error) {
        if (error instanceof ArtifactTransferRejectedError || error instanceof ArtifactTransferCanceledError || attempt === attempts) throw error;
        lastError = error;
        await delay(Math.min((this.options.reconnectDelayMs ?? 500) * 2 ** attempt, 5_000));
      }
    }
    throw lastError ?? new Error("Artifact transfer could not be resumed");
  }

  private async sendAndWait(
    transferId: string,
    statuses: readonly DeviceArtifactControlMessage["payload"]["status"][],
    send: () => Promise<void>,
    signal?: AbortSignal,
  ): Promise<DeviceArtifactControlMessage> {
    throwIfArtifactCanceled(signal);
    const waiter = this.createWaiter(transferId, statuses, signal);
    try {
      await send();
      return await waiter.promise;
    } catch (error) {
      waiter.cancel();
      throw error;
    }
  }

  private createWaiter(
    transferId: string,
    statuses: readonly DeviceArtifactControlMessage["payload"]["status"][],
    signal?: AbortSignal,
  ): { promise: Promise<DeviceArtifactControlMessage>; cancel: () => void } {
    let cancel = () => {};
    const promise = new Promise<DeviceArtifactControlMessage>((resolve, reject) => {
      const listeners = this.waiters.get(transferId) ?? new Set();
      this.waiters.set(transferId, listeners);
      const timer = setTimeout(() => finish(new Error("Artifact acknowledgment timed out")), this.options.acknowledgmentTimeoutMs ?? 10_000);
      const onAbort = () => finish(new ArtifactTransferCanceledError("Artifact publish was canceled"));
      const listener = (message: DeviceArtifactControlMessage) => {
        if (statuses.includes(message.payload.status)) finish(undefined, message);
      };
      const finish = (error?: Error, message?: DeviceArtifactControlMessage) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        listeners.delete(listener);
        if (listeners.size === 0) this.waiters.delete(transferId);
        if (error) reject(error);
        else resolve(message!);
      };
      cancel = () => finish(new Error("Artifact publish was canceled"));
      listeners.add(listener);
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
    promise.catch(() => undefined);
    return { promise, cancel };
  }

  private async persist(
    transferId: string,
    data: Uint8Array | AsyncIterable<Uint8Array>,
    record: StoredArtifactRecord,
  ): Promise<ArtifactSource> {
    if (this.loadRecords().length >= (this.options.maximumPendingTransfers ?? 2)) {
      throw new Error("Artifact outbox is full");
    }
    const dataPath = this.dataPath(transferId);
    const temporaryDataPath = `${dataPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    const hash = createHash("sha256");
    let size = 0;
    try {
      const handle = fs.openSync(temporaryDataPath, "wx", 0o600);
      try {
        if (data instanceof Uint8Array) {
          fs.writeSync(handle, data);
          hash.update(data);
          size = data.length;
        } else {
          for await (const value of data) {
            if (!(value instanceof Uint8Array)) throw new Error("Artifact stream yielded invalid bytes");
            size += value.length;
            if (size > record.size) throw new Error("Artifact stream exceeded its declared size");
            fs.writeSync(handle, value);
            hash.update(value);
          }
        }
        fs.fsyncSync(handle);
      } finally {
        fs.closeSync(handle);
      }
    } catch (error) {
      fs.rmSync(temporaryDataPath, { force: true });
      this.options.onWarning?.("storage_failure", transferId);
      throw error;
    }
    if (size !== record.size) {
      fs.rmSync(temporaryDataPath, { force: true });
      throw new Error("Artifact size does not match its content");
    }
    if (hash.digest("hex") !== record.sha256) {
      fs.rmSync(temporaryDataPath, { force: true });
      throw new Error("Artifact SHA-256 does not match its content");
    }
    fs.renameSync(temporaryDataPath, dataPath);
    fs.chmodSync(dataPath, 0o600);
    try {
      writeAtomicJson(this.recordPath(transferId), record);
    } catch (error) {
      fs.rmSync(dataPath, { force: true });
      this.options.onWarning?.("storage_failure", transferId);
      throw error;
    }
    return { filePath: dataPath };
  }

  private loadRecords(): StoredArtifactRecord[] {
    if (!this.storageDirectory) return [];
    ensurePrivateDirectory(this.storageDirectory);
    const names = fs.readdirSync(this.storageDirectory);
    const records: StoredArtifactRecord[] = [];
    for (const name of names.filter(value => value.endsWith(".json"))) {
      const transferId = name.slice(0, -5);
      try {
        const record = JSON.parse(fs.readFileSync(path.join(this.storageDirectory, name), "utf8")) as StoredArtifactRecord;
        this.validateStoredRecord(record, transferId);
        const dataPath = this.dataPath(transferId);
        if (!fs.existsSync(dataPath) || fs.statSync(dataPath).size !== record.size) throw new Error("Artifact data is unavailable");
        fs.chmodSync(path.join(this.storageDirectory, name), 0o600);
        fs.chmodSync(dataPath, 0o600);
        records.push(record);
      } catch {
        this.removePersisted(transferId);
        this.options.onWarning?.("corrupt_record", UUID_PATTERN.test(transferId) ? transferId : undefined);
      }
    }
    const knownTransfers = new Set(records.map(record => record.transferId));
    for (const name of names.filter(value => value.endsWith(".bin"))) {
      const transferId = name.slice(0, -4);
      if (knownTransfers.has(transferId)) continue;
      fs.rmSync(path.join(this.storageDirectory, name), { force: true });
      this.options.onWarning?.("corrupt_record", UUID_PATTERN.test(transferId) ? transferId : undefined);
    }
    return records;
  }

  private validateStoredRecord(record: StoredArtifactRecord, transferId: string): void {
    const keys = Object.keys(record).sort((left, right) => left.localeCompare(right)).join(",");
    if (keys !== "contentType,createdAt,parent,purpose,sha256,size,transferId,version"
      || record.version !== RECORD_VERSION || record.transferId !== transferId || !UUID_PATTERN.test(record.transferId)
      || !Number.isSafeInteger(record.size) || record.size <= 0 || record.size > (this.options.maximumArtifactBytes ?? 5 * 1024 * 1024)
      || !/^[a-f0-9]{64}$/.test(record.sha256) || Number.isNaN(Date.parse(record.createdAt))
      || !PURPOSE_PATTERN.test(record.purpose) || !CONTENT_TYPE_PATTERN.test(record.contentType)
      || !record.parent || !["command", "event"].includes(record.parent.type) || typeof record.parent.id !== "string") {
      throw new Error("Artifact outbox record is invalid");
    }
    validateProtocolId(record.parent.id, "artifact parent ID");
  }

  private async collect(data: Uint8Array | AsyncIterable<Uint8Array>, expectedSize: number): Promise<Uint8Array> {
    if (data instanceof Uint8Array) {
      if (data.length !== expectedSize) throw new Error("Artifact size does not match its content");
      return data;
    }
    const values: Uint8Array[] = [];
    let size = 0;
    for await (const value of data) {
      if (!(value instanceof Uint8Array)) throw new Error("Artifact stream yielded invalid bytes");
      size += value.length;
      if (size > expectedSize) throw new Error("Artifact stream exceeded its declared size");
      values.push(value);
    }
    if (size !== expectedSize) throw new Error("Artifact size does not match its content");
    const result = new Uint8Array(size);
    let offset = 0;
    for (const value of values) {
      result.set(value, offset);
      offset += value.length;
    }
    return result;
  }

  private readChunk(source: ArtifactSource, offset: number, length: number): Uint8Array {
    if (source.data) return source.data.slice(offset, offset + length);
    if (!source.filePath) throw new Error("Artifact source is unavailable");
    const handle = fs.openSync(source.filePath, "r");
    try {
      const bytes = Buffer.allocUnsafe(length);
      const read = fs.readSync(handle, bytes, 0, length, offset);
      if (read !== length) throw new Error("Artifact source ended before its declared size");
      return bytes;
    } finally {
      fs.closeSync(handle);
    }
  }

  private async sourceHash(source: ArtifactSource): Promise<string> {
    if (source.data) return sha256Hex(source.data);
    if (!source.filePath) throw new Error("Artifact source is unavailable");
    return createHash("sha256").update(fs.readFileSync(source.filePath)).digest("hex");
  }

  private validate(input: PublishActionArtifactInput): void {
    const maximum = this.options.maximumArtifactBytes ?? 5 * 1024 * 1024;
    if (!Number.isSafeInteger(input.size) || input.size <= 0 || input.size > maximum) throw new Error("Artifact size is invalid");
    if (!/^[a-f0-9]{64}$/i.test(input.sha256)) throw new Error("Artifact SHA-256 is invalid");
    if (!PURPOSE_PATTERN.test(input.purpose) || !CONTENT_TYPE_PATTERN.test(input.contentType)) throw new Error("Artifact metadata is invalid");
    if (input.parent) {
      if (typeof input.parent.id !== "string" || !["command", "event"].includes(input.parent.type)) {
        throw new Error("Artifact parent is invalid");
      }

      validateProtocolId(input.parent.id, "artifact parent ID");
    }
  }

  private chunkBytesFor(artifactSize: number): number {
    const configuredChunkBytes = this.options.chunkBytes ?? 128 * 1024;
    const inlineThresholdBytes = this.options.inlineThresholdBytes ?? 32 * 1024;
    if (!Number.isSafeInteger(configuredChunkBytes) || configuredChunkBytes < 1) {
      throw new Error("Artifact chunk size is invalid");
    }
    if (!Number.isSafeInteger(inlineThresholdBytes) || inlineThresholdBytes < 0) {
      throw new Error("Artifact inline threshold is invalid");
    }
    const boundedChunkBytes = Math.min(configuredChunkBytes, this.negotiatedChunkBytes ?? configuredChunkBytes);
    return inlineThresholdBytes > 0 && artifactSize <= inlineThresholdBytes
      ? Math.min(artifactSize, boundedChunkBytes)
      : Math.min(boundedChunkBytes, inlineThresholdBytes || boundedChunkBytes);
  }

  private recordPath(transferId: string): string {
    return path.join(this.storageDirectory as string, `${transferId}.json`);
  }

  private dataPath(transferId: string): string {
    return path.join(this.storageDirectory as string, `${transferId}.bin`);
  }

  private removePersisted(transferId: string): void {
    if (!this.storageDirectory) return;
    fs.rmSync(this.recordPath(transferId), { force: true });
    fs.rmSync(this.dataPath(transferId), { force: true });
  }

  private async cancelRemoteTransfer(transferId: string): Promise<void> {
    try {
      await this.options.channel.sendControl({
        type: "artifact_cancel",
        messageId: randomUUID(),
        sentAt: new Date().toISOString(),
        payload: { transferId },
      });
    } catch {
      this.options.onWarning?.("resume_failed", transferId);
    }
  }

  private safeReason(message: DeviceArtifactControlMessage): string {
    return stringField(message, "reason") ?? `Artifact transfer ${message.payload.status}`;
  }
}

async function sha256Hex(value: Uint8Array): Promise<string> {
  return createHash("sha256").update(value).digest("hex");
}

function ensurePrivateDirectory(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
}

function writeAtomicJson(filePath: string, value: StoredArtifactRecord): void {
  const temporary = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
  const handle = fs.openSync(temporary, "r+");
  try {
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  fs.renameSync(temporary, filePath);
  fs.chmodSync(filePath, 0o600);
}

class ArtifactTransferRejectedError extends Error {}
class ArtifactTransferCanceledError extends Error {}

function rethrowTerminalArtifactError(error: unknown): void {
  if (error instanceof ArtifactTransferRejectedError || error instanceof ArtifactTransferCanceledError) throw error;
}

function throwIfArtifactCanceled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ArtifactTransferCanceledError("Artifact publish was canceled");
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function stringField(message: DeviceArtifactControlMessage, field: "mediaId" | "contentType" | "reason"): string | undefined {
  const value = message.payload[field];
  return typeof value === "string" ? value : undefined;
}

function numberField(message: DeviceArtifactControlMessage, field: "nextSequence" | "receivedBytes" | "size"): number | undefined {
  const value = message.payload[field];
  return Number.isSafeInteger(value) ? Number(value) : undefined;
}
