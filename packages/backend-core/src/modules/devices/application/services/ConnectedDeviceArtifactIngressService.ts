import { createHash } from "node:crypto";
import { inject, injectable, optional } from "inversify";
import { validateProtocolId } from "@gaia-framework/connected-device-protocol";
import type { ConfigService } from "@gaia-framework/config";
import type { MediaAppService } from "../../../../core/application/services/media/MediaAppService.js";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { ObjectStorageService } from "../../../../core/domain/ports/services/storage/ObjectStorageService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { ConnectedDeviceArtifactTransfer } from "../../domain/entities/ConnectedDeviceArtifact.js";
import type { ConnectedDeviceArtifactRepository } from "../../domain/ports/repositories/ConnectedDeviceArtifactRepository.js";
import type { ConnectedDeviceRepository } from "../../domain/ports/repositories/ConnectedDeviceRepository.js";
import type {
  ArtifactChunkResult,
  ArtifactCommitResult,
  ArtifactStartResult,
  AuthenticatedArtifactChunk,
  AuthenticatedArtifactCompletion,
  AuthenticatedArtifactContext,
  AuthenticatedArtifactStart,
  ConnectedDeviceArtifactIngress,
} from "../ports/services/ConnectedDeviceArtifactIngress.js";
import { DeviceTypes } from "../../infrastructure/di/types.js";

const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i;

@injectable()
export class ConnectedDeviceArtifactIngressService implements ConnectedDeviceArtifactIngress {
  @inject(CoreTypes.MetricsService) @optional()
  private readonly metrics?: MetricsService;

  constructor(
    @inject(DeviceTypes.ConnectedDeviceArtifactRepository)
    private readonly artifacts: ConnectedDeviceArtifactRepository,
    @inject(DeviceTypes.ConnectedDeviceRepository)
    private readonly devices: ConnectedDeviceRepository,
    @inject(CoreTypes.ObjectStorageService)
    private readonly objectStorage: ObjectStorageService,
    @inject(CoreTypes.MediaAppService)
    private readonly media: MediaAppService,
    @inject(CoreTypes.ConfigService)
    private readonly config: ConfigService,
    @inject(CoreTypes.LoggerService)
    private readonly logger: LoggerService,
  ) {}

  capabilities(): Readonly<{ maximumChunkBytes: number }> {
    return { maximumChunkBytes: this.chunkBytes() };
  }

  async start(input: AuthenticatedArtifactStart): Promise<ArtifactStartResult> {
    await this.assertContext(input);
    this.validateStart(input);
    const parentExpiresAt = await this.resolveOwnedParentExpiration(input);
    if (parentExpiresAt === null) {
      this.recordArtifact("rejected", input.transport);
      return { status: "rejected", reason: "artifact_parent_invalid" };
    }
    const now = new Date();
    const existing = await this.artifacts.findTransfer(input.transferId);
    if (!existing && await this.artifacts.countActiveTransfers(input.deviceId, now) >= this.maximumConcurrent()) {
      this.recordArtifact("rejected", input.transport);
      return { status: "rejected", reason: "artifact_quota_exceeded" };
    }
    const transfer: ConnectedDeviceArtifactTransfer = {
      id: input.transferId,
      userId: input.userId,
      deviceId: input.deviceId,
      connectionId: input.connectionId ?? null,
      transport: input.transport,
      purpose: input.purpose,
      contentType: input.contentType.toLowerCase(),
      size: input.size,
      sha256: input.sha256.toLowerCase(),
      status: "receiving",
      parentType: input.parent.type,
      parentId: input.parent.id,
      nextSequence: 0,
      receivedBytes: 0,
      stagingPrefix: `users/${input.userId}/connected-devices/${input.deviceId}/artifact-staging/${input.transferId}`,
      stagedMediaId: null,
      mediaId: null,
      mediaPublishedAt: null,
      lastError: null,
      expiresAt: new Date(Math.min(
        now.getTime() + this.transferTtlMs(),
        parentExpiresAt?.getTime() ?? Number.POSITIVE_INFINITY,
      )),
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const result = await this.artifacts.createOrGetTransfer(transfer);
    if (result.state === "conflict") {
      this.recordArtifact("rejected", input.transport);
      return { status: "rejected", reason: "artifact_transfer_conflict" };
    }
    if (result.transfer.status === "committed") {
      this.recordArtifact("resumed", input.transport);
      return { status: "resume", nextSequence: result.transfer.nextSequence, receivedBytes: result.transfer.receivedBytes, expiresAt: result.transfer.expiresAt.toISOString() };
    }
    if (result.transfer.status !== "receiving" || result.transfer.expiresAt.getTime() <= now.getTime()) {
      this.recordArtifact("rejected", input.transport);
      return { status: "rejected", reason: "artifact_transfer_inactive" };
    }
    this.recordArtifact(result.state === "created" ? "started" : "resumed", input.transport);
    return {
      status: result.state === "created" ? "accept" : "resume",
      nextSequence: result.transfer.nextSequence,
      receivedBytes: result.transfer.receivedBytes,
      expiresAt: result.transfer.expiresAt.toISOString(),
    };
  }

  async acceptChunk(input: AuthenticatedArtifactChunk): Promise<ArtifactChunkResult> {
    await this.assertContext(input);
    if (!isProtocolId(input.transferId) || !Number.isSafeInteger(input.sequence) || input.sequence < 0
      || !Number.isSafeInteger(input.offset) || input.offset < 0 || !SHA256_PATTERN.test(input.sha256)
      || !Buffer.isBuffer(input.bytes) || input.bytes.length === 0 || input.bytes.length > this.chunkBytes()) {
      return { status: "rejected", reason: "artifact_chunk_invalid" };
    }
    const transfer = await this.requireOwnedTransfer(input);
    if (!transfer) return { status: "rejected", reason: "artifact_transfer_not_found" };
    if (transfer.expiresAt.getTime() <= Date.now()) {
      await this.expireTransfer(transfer);
      return { status: "rejected", reason: "artifact_transfer_expired" };
    }
    if (!await this.isTransferParentActive(transfer)) {
      await this.cancelTransfer(transfer, "artifact_parent_inactive");
      return { status: "rejected", reason: "artifact_parent_inactive" };
    }
    const actualHash = createHash("sha256").update(input.bytes).digest("hex");
    if (actualHash !== input.sha256.toLowerCase()) return { status: "rejected", reason: "artifact_chunk_hash_mismatch" };
    const preflight = await this.preflightChunk(transfer, input, actualHash);
    if (preflight) return preflight;
    const options = {
      path: transfer.stagingPrefix,
      fileName: String(input.sequence).padStart(8, "0"),
      extension: "chunk",
      contentType: "application/octet-stream",
      contentHash: actualHash,
    };
    const location = this.objectStorage.resolveObjectLocation(options);
    try {
      await this.objectStorage.ensureObject(location, input.bytes, options);
    } catch {
      return { status: "rejected", reason: "artifact_storage_unavailable" };
    }
    const result = await this.artifacts.recordChunk({
      transferId: input.transferId,
      sequence: input.sequence,
      offset: input.offset,
      byteCount: input.bytes.length,
      sha256: actualHash,
      storageBucket: location.bucket,
      storageKey: location.key,
      now: new Date(),
    });
    if (result.state === "accepted" || result.state === "duplicate") {
      this.metrics?.incrementCounter("connected_device_artifact_chunks_total", 1, { transport: input.transport, outcome: result.state });
      if (result.state === "accepted") this.metrics?.incrementCounter("connected_device_artifact_bytes_total", input.bytes.length, { transport: input.transport });
      return {
        status: "chunk_ack",
        sequence: input.sequence,
        nextSequence: result.transfer.nextSequence,
        receivedBytes: result.transfer.receivedBytes,
      };
    }
    if (result.state === "out_of_order") {
      return { status: "resume", nextSequence: result.transfer.nextSequence, receivedBytes: result.transfer.receivedBytes, reason: "artifact_chunk_out_of_order" };
    }
    return { status: "rejected", reason: result.state === "conflict" ? "artifact_chunk_conflict" : "artifact_transfer_inactive" };
  }

  async complete(input: AuthenticatedArtifactCompletion): Promise<ArtifactCommitResult> {
    await this.assertContext(input);
    const existing = await this.requireOwnedTransfer(input);
    if (existing?.status === "committed" && existing.mediaId) {
      return this.recoverCommittedMedia(existing);
    }
    const preparation = await this.prepareCompletion(input);
    if (preparation.kind === "result") return preparation.result;
    const claimed = preparation.transfer;
    const chunks = await this.artifacts.listChunks(claimed.id);
    let buffer: Buffer;
    try {
      buffer = await this.assembleArtifact(claimed, chunks);
    } catch (error) {
      if (isArtifactContentFailure(error)) {
        await this.artifacts.markTerminal(claimed.id, "rejected", error.message, new Date());
        await this.deleteStagedChunks(claimed.id, chunks);
        return { status: "rejected", reason: error.message };
      }
      await this.artifacts.releaseCompletion(claimed.id, "artifact_storage_unavailable", new Date());
      this.logCommitFailure(claimed.id, error);
      return { status: "resume", nextSequence: claimed.nextSequence, receivedBytes: claimed.receivedBytes, reason: "artifact_storage_unavailable" };
    }
    try {
      const saved = await this.media.stageConnectedDeviceMedia({
        userId: claimed.userId,
        deviceId: claimed.deviceId,
        sessionId: input.sessionId,
        connectionId: input.connectionId ?? null,
        buffer,
        mimeType: claimed.contentType,
        fileSize: claimed.size,
        source: claimed.purpose,
        metadata: { artifactTransferId: claimed.id, parentType: claimed.parentType, parentId: claimed.parentId },
      });
      const staged = await this.artifacts.recordStagedMedia(claimed.id, saved.mediaId, new Date());
      if (!staged) {
        await this.discardStagedMedia(saved.mediaId, claimed.userId);
        throw new Error("artifact_staging_state_lost");
      }
      const committed = await this.artifacts.markCommitted(claimed.id, saved.mediaId, new Date());
      if (!committed) {
        await this.artifacts.markTerminal(claimed.id, "canceled", "artifact_parent_inactive", new Date());
        await this.discardStagedMedia(saved.mediaId, claimed.userId, claimed.id);
        await this.deleteStagedChunks(claimed.id, chunks);
        return { status: "rejected", reason: "artifact_parent_inactive" };
      }
      const published = await this.publishCommittedMedia(committed);
      await this.deleteStagedChunks(claimed.id, chunks);
      this.recordArtifact("committed", input.transport);
      this.metrics?.recordHistogram("connected_device_artifact_commit_latency_ms", Math.max(0, Date.now() - claimed.createdAt.getTime()), { transport: input.transport });
      return published;
    } catch (error) {
      if (error instanceof AppError && error.statusCode >= 400 && error.statusCode < 500) {
        await this.artifacts.markTerminal(claimed.id, "rejected", "artifact_media_invalid", new Date());
        await this.deleteStagedChunks(claimed.id, chunks);
        return { status: "rejected", reason: "artifact_media_invalid" };
      }
      const current = await this.artifacts.findTransfer(claimed.id);
      if (current?.status !== "committed") {
        await this.artifacts.releaseCompletion(claimed.id, "artifact_commit_unavailable", new Date());
      }
      this.logCommitFailure(claimed.id, error);
      return { status: "resume", nextSequence: claimed.nextSequence, receivedBytes: claimed.receivedBytes, reason: "artifact_commit_unavailable" };
    }
  }

  private async prepareCompletion(
    input: AuthenticatedArtifactCompletion,
  ): Promise<{ kind: "result"; result: ArtifactCommitResult } | { kind: "claimed"; transfer: ConnectedDeviceArtifactTransfer }> {
    const transfer = await this.requireOwnedTransfer(input);
    if (!transfer) return { kind: "result", result: { status: "rejected", reason: "artifact_transfer_not_found" } };
    const terminal = this.existingCompletionResult(transfer);
    if (terminal) return { kind: "result", result: terminal };
    if (transfer.status === "committing") {
      return {
        kind: "result",
        result: {
          status: "resume",
          nextSequence: transfer.nextSequence,
          receivedBytes: transfer.receivedBytes,
          reason: "artifact_commit_pending",
        },
      };
    }
    if (transfer.expiresAt.getTime() <= Date.now()) {
      await this.expireTransfer(transfer);
      return { kind: "result", result: { status: "rejected", reason: "artifact_transfer_expired" } };
    }
    if (!await this.isTransferParentActive(transfer)) {
      await this.cancelTransfer(transfer, "artifact_parent_inactive");
      return { kind: "result", result: { status: "rejected", reason: "artifact_parent_inactive" } };
    }
    if (transfer.receivedBytes !== transfer.size) {
      return {
        kind: "result",
        result: { status: "resume", nextSequence: transfer.nextSequence, receivedBytes: transfer.receivedBytes, reason: "artifact_transfer_incomplete" },
      };
    }
    const claimed = await this.artifacts.claimCompletion(transfer.id, new Date());
    if (!claimed) {
      const current = await this.requireOwnedTransfer(input);
      const currentResult = current && this.existingCompletionResult(current);
      if (currentResult) return { kind: "result", result: currentResult };
      if (current?.status === "committing") {
        return {
          kind: "result",
          result: {
            status: "resume",
            nextSequence: current.nextSequence,
            receivedBytes: current.receivedBytes,
            reason: "artifact_commit_pending",
          },
        };
      }
      return { kind: "result", result: { status: "rejected", reason: "artifact_transfer_inactive" } };
    }
    const claimedResult = this.existingCompletionResult(claimed);
    return claimedResult
      ? { kind: "result", result: claimedResult }
      : { kind: "claimed", transfer: claimed };
  }

  private existingCompletionResult(transfer: ConnectedDeviceArtifactTransfer): ArtifactCommitResult | undefined {
    return transfer.status === "committed" && transfer.mediaId && transfer.mediaPublishedAt
      ? { status: "committed", mediaId: transfer.mediaId, contentType: transfer.contentType, size: transfer.size }
      : undefined;
  }

  async cancel(input: AuthenticatedArtifactCompletion): Promise<void> {
    await this.assertContext(input);
    const transfer = await this.requireOwnedTransfer(input);
    if (!transfer || transfer.status === "committed") return;
    await this.cancelTransfer(transfer, null);
  }

  async cancelForCommand(userId: string, deviceId: string, commandId: string): Promise<number> {
    const transfers = await this.artifacts.listCancelableForParent(deviceId, "command", commandId);
    const owned = transfers.filter(transfer => transfer.userId === userId);
    for (const transfer of owned) await this.cancelTransfer(transfer, "artifact_parent_canceled");
    return owned.length;
  }

  async cleanupExpired(limit = 100): Promise<number> {
    const boundedLimit = Math.min(Math.max(1, limit), 1_000);
    const expired = await this.artifacts.listExpired(new Date(), boundedLimit);
    for (const transfer of expired) {
      await this.expireTransfer(transfer);
      this.recordArtifact("expired", transfer.transport);
    }
    const cleanup = await this.artifacts.listCleanupCandidates(boundedLimit);
    for (const transfer of cleanup) {
      if (transfer.status === "committed" && transfer.mediaId && !transfer.mediaPublishedAt) {
        try {
          await this.publishCommittedMedia(transfer);
        } catch (error) {
          this.logCommitFailure(transfer.id, error);
        }
      } else if (transfer.stagedMediaId && !transfer.mediaPublishedAt) {
        await this.discardStagedMedia(transfer.stagedMediaId, transfer.userId, transfer.id);
      }
      await this.deleteStagedChunks(transfer.id, await this.artifacts.listChunks(transfer.id));
    }
    return expired.length + cleanup.length;
  }

  private async assertContext(input: AuthenticatedArtifactContext): Promise<void> {
    const device = await this.devices.findDeviceByGlobalId(input.deviceId);
    if (device?.userId !== input.userId || device.status === "revoked" || device.transport !== input.transport) {
      throw new Error("Connected-device artifact authority is invalid");
    }
    const connection = await this.devices.findConnectionBySessionId(input.sessionId);
    if (connection?.userId !== input.userId || connection.deviceId !== input.deviceId
      || connection.transport !== input.transport || connection.status !== "connected") {
      throw new Error("Connected-device artifact session is invalid");
    }
  }

  private validateStart(input: AuthenticatedArtifactStart): void {
    if (!isProtocolId(input.transferId) || !isProtocolId(input.purpose)
      || !MIME_PATTERN.test(input.contentType) || !SHA256_PATTERN.test(input.sha256)
      || !Number.isSafeInteger(input.size) || input.size <= 0 || input.size > this.maximumArtifactBytes()
      || !isProtocolId(input.parent.id)
      || (input.parent.type !== "command" && input.parent.type !== "event")) {
      throw new Error("Connected-device artifact start is invalid");
    }
  }

  private async requireOwnedTransfer(input: AuthenticatedArtifactContext & { transferId: string }): Promise<ConnectedDeviceArtifactTransfer | null> {
    const transfer = await this.artifacts.findTransfer(input.transferId);
    return transfer?.userId === input.userId && transfer.deviceId === input.deviceId && transfer.transport === input.transport
      ? transfer
      : null;
  }

  private async resolveOwnedParentExpiration(input: AuthenticatedArtifactStart): Promise<Date | undefined | null> {
    if (input.parent.type === "command") {
      const command = await this.devices.findCommandById(input.parent.id);
      if (command?.userId !== input.userId || command.deviceId !== input.deviceId
        || !["pending", "dispatched", "received"].includes(command.status)
        || command.expiresAt.getTime() <= Date.now()) {
        return null;
      }
      return command.expiresAt;
    }
    const event = await this.devices.findEventById(input.parent.id);
    const sourceEvent = event ?? await this.devices.findEventBySourceId(input.deviceId, input.parent.id);
    return sourceEvent?.userId === input.userId && sourceEvent.deviceId === input.deviceId
      ? undefined
      : null;
  }

  private async isTransferParentActive(transfer: ConnectedDeviceArtifactTransfer): Promise<boolean> {
    if (transfer.parentType === "event") {
      const event = await this.devices.findEventById(transfer.parentId)
        ?? await this.devices.findEventBySourceId(transfer.deviceId, transfer.parentId);
      return event?.userId === transfer.userId && event.deviceId === transfer.deviceId;
    }
    const command = await this.devices.findCommandById(transfer.parentId);
    return command?.userId === transfer.userId
      && command.deviceId === transfer.deviceId
      && ["pending", "dispatched", "received"].includes(command.status)
      && command.expiresAt.getTime() > Date.now();
  }

  private async publishCommittedMedia(transfer: ConnectedDeviceArtifactTransfer): Promise<ArtifactCommitResult> {
    if (!transfer.mediaId) throw new Error("artifact_committed_media_missing");
    if (transfer.parentType === "event") {
      const event = await this.devices.attachMediaToEvent({
        deviceId: transfer.deviceId,
        sourceEventId: transfer.parentId,
        mediaId: transfer.mediaId,
        contentType: transfer.contentType,
        size: transfer.size,
      });
      if (event?.userId !== transfer.userId) throw new Error("artifact_parent_event_unavailable");
    }
    const saved = await this.media.publishStagedConnectedDeviceMedia(transfer.mediaId, transfer.userId);
    await this.artifacts.markMediaPublished(transfer.id, new Date());
    return { status: "committed", mediaId: saved.mediaId, contentType: saved.mimeType, size: saved.fileSize };
  }

  private async recoverCommittedMedia(transfer: ConnectedDeviceArtifactTransfer): Promise<ArtifactCommitResult> {
    if (transfer.mediaPublishedAt && transfer.mediaId) {
      return { status: "committed", mediaId: transfer.mediaId, contentType: transfer.contentType, size: transfer.size };
    }
    try {
      return await this.publishCommittedMedia(transfer);
    } catch (error) {
      this.logCommitFailure(transfer.id, error);
      return { status: "resume", nextSequence: transfer.nextSequence, receivedBytes: transfer.receivedBytes, reason: "artifact_commit_unavailable" };
    }
  }

  private async cancelTransfer(transfer: ConnectedDeviceArtifactTransfer, reason: string | null): Promise<void> {
    const canceled = await this.artifacts.markTerminal(transfer.id, "canceled", reason, new Date());
    if (!canceled || canceled.status === "committed") return;
    this.recordArtifact("canceled", transfer.transport);
    if (canceled.stagedMediaId && !canceled.mediaPublishedAt) {
      await this.discardStagedMedia(canceled.stagedMediaId, canceled.userId, canceled.id);
    }
    await this.deleteStagedChunks(canceled.id, await this.artifacts.listChunks(canceled.id));
  }

  private async discardStagedMedia(mediaId: string, userId: string, transferId?: string): Promise<void> {
    try {
      await this.media.discardStagedConnectedDeviceMedia(mediaId, userId);
      if (transferId) await this.artifacts.clearStagedMedia(transferId, mediaId, new Date());
    } catch {
      this.logger.warn("[ConnectedDeviceArtifactIngress] Staged Media cleanup was deferred", {
        mediaId,
        category: "artifact_staged_media_cleanup_deferred",
      });
    }
  }

  private async assembleArtifact(
    transfer: ConnectedDeviceArtifactTransfer,
    chunks: Awaited<ReturnType<ConnectedDeviceArtifactRepository["listChunks"]>>,
  ): Promise<Buffer> {
    const buffers: Buffer[] = [];
    let expectedOffset = 0;
    for (let sequence = 0; sequence < chunks.length; sequence += 1) {
      const chunk = chunks[sequence];
      if (chunk?.sequence !== sequence || chunk.offset !== expectedOffset) {
        throw new Error("artifact_chunk_sequence_invalid");
      }
      const bytes = await this.objectStorage.getObject({ bucket: chunk.storageBucket, key: chunk.storageKey });
      if (bytes.length !== chunk.byteCount || createHash("sha256").update(bytes).digest("hex") !== chunk.sha256) {
        throw new Error("artifact_chunk_content_invalid");
      }
      buffers.push(bytes);
      expectedOffset += bytes.length;
    }
    const buffer = Buffer.concat(buffers, transfer.size);
    if (buffer.length !== transfer.size || createHash("sha256").update(buffer).digest("hex") !== transfer.sha256) {
      throw new Error("artifact_content_hash_mismatch");
    }
    return buffer;
  }

  private logCommitFailure(transferId: string, error: unknown): void {
    this.logger.warn("[ConnectedDeviceArtifactIngress] Artifact commit deferred", {
      transferId,
      category: error instanceof Error ? error.name.slice(0, 80) : "unknown",
    });
  }

  private async expireTransfer(transfer: ConnectedDeviceArtifactTransfer): Promise<void> {
    await this.artifacts.markTerminal(transfer.id, "expired", null, new Date());
    await this.deleteStagedChunks(transfer.id, await this.artifacts.listChunks(transfer.id));
  }

  private async preflightChunk(
    transfer: ConnectedDeviceArtifactTransfer,
    input: AuthenticatedArtifactChunk,
    actualHash: string,
  ): Promise<ArtifactChunkResult | null> {
    if (input.sequence > transfer.nextSequence || input.offset > transfer.receivedBytes) {
      return {
        status: "resume",
        nextSequence: transfer.nextSequence,
        receivedBytes: transfer.receivedBytes,
        reason: "artifact_chunk_out_of_order",
      };
    }
    if (input.sequence === transfer.nextSequence && input.offset === transfer.receivedBytes) return null;
    const existing = await this.artifacts.findChunk(input.transferId, input.sequence);
    if (existing?.offset === input.offset
      && existing.byteCount === input.bytes.length
      && existing.sha256 === actualHash) {
      return {
        status: "chunk_ack",
        sequence: input.sequence,
        nextSequence: transfer.nextSequence,
        receivedBytes: transfer.receivedBytes,
      };
    }
    return { status: "rejected", reason: "artifact_chunk_conflict" };
  }

  private async deleteStagedChunks(
    transferId: string,
    chunks: Awaited<ReturnType<ConnectedDeviceArtifactRepository["listChunks"]>>,
  ): Promise<void> {
    try {
      for (const chunk of chunks) {
        await this.objectStorage.deleteObject({ bucket: chunk.storageBucket, key: chunk.storageKey });
      }
      await this.artifacts.deleteChunks(transferId);
    } catch {
      this.logger.warn("[ConnectedDeviceArtifactIngress] Artifact staging cleanup deferred", {
        transferId,
        category: "object_storage_unavailable",
      });
    }
  }

  private maximumArtifactBytes(): number {
    return this.config.getOptionalNumber("connectedDevices.media.maxImageBytes") ?? 5 * 1024 * 1024;
  }

  private chunkBytes(): number {
    return this.config.getOptionalNumber("connectedDevices.artifacts.chunkBytes") ?? 128 * 1024;
  }

  private transferTtlMs(): number {
    return (this.config.getOptionalNumber("connectedDevices.artifacts.transferTtlSeconds") ?? 600) * 1_000;
  }

  private maximumConcurrent(): number {
    return this.config.getOptionalNumber("connectedDevices.artifacts.maximumConcurrentPerDevice") ?? 2;
  }

  private recordArtifact(outcome: string, transport: string): void {
    this.metrics?.incrementCounter("connected_device_artifacts_total", 1, { outcome, transport });
  }
}

function isProtocolId(value: string): boolean {
  try {
    validateProtocolId(value);
    return true;
  } catch {
    return false;
  }
}

function isArtifactContentFailure(error: unknown): error is Error {
  return error instanceof Error && [
    "artifact_chunk_sequence_invalid",
    "artifact_chunk_content_invalid",
    "artifact_content_hash_mismatch",
  ].includes(error.message);
}
