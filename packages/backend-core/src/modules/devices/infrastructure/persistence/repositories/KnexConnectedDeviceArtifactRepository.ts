import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import type {
  ConnectedDeviceArtifactChunk,
  ConnectedDeviceArtifactTransfer,
} from "../../../domain/entities/ConnectedDeviceArtifact.js";
import type {
  ConnectedDeviceArtifactRepository,
  CreateArtifactTransferResult,
  RecordArtifactChunkResult,
} from "../../../domain/ports/repositories/ConnectedDeviceArtifactRepository.js";

@injectable()
export class KnexConnectedDeviceArtifactRepository implements ConnectedDeviceArtifactRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly knex: Knex) {}

  async createOrGetTransfer(transfer: ConnectedDeviceArtifactTransfer): Promise<CreateArtifactTransferResult> {
    return this.knex.transaction(async trx => {
      const inserted = await trx("connected_device_artifact_transfers")
        .insert(this.toTransferRow(transfer))
        .onConflict("id")
        .ignore()
        .returning("*");
      if (inserted[0]) return { state: "created", transfer: this.fromTransferRow(inserted[0]) };
      const existing = await trx("connected_device_artifact_transfers").where({ id: transfer.id }).first();
      if (!existing) throw new Error("Artifact transfer disappeared during creation");
      const mapped = this.fromTransferRow(existing);
      return this.sameIntent(mapped, transfer)
        ? { state: "existing", transfer: mapped }
        : { state: "conflict", transfer: mapped };
    });
  }

  async findTransfer(transferId: string): Promise<ConnectedDeviceArtifactTransfer | null> {
    const row = await this.knex("connected_device_artifact_transfers").where({ id: transferId }).first();
    return row ? this.fromTransferRow(row) : null;
  }

  async countActiveTransfers(deviceId: string, now: Date): Promise<number> {
    const row = await this.knex("connected_device_artifact_transfers")
      .where({ deviceId })
      .whereIn("status", ["receiving", "committing"])
      .andWhere("expiresAt", ">", now)
      .count<{ count: string | number }[]>("id as count")
      .first();
    return Number(row?.count ?? 0);
  }

  async summarizeActiveTransfers(
    userId: string,
    deviceIds: readonly string[],
    now: Date,
  ): Promise<Map<string, { pendingCount: number; pendingBytes: number; oldestCreatedAt?: Date }>> {
    if (deviceIds.length === 0) return new Map();
    const rows = await this.knex("connected_device_artifact_transfers")
      .select("deviceId")
      .where({ userId })
      .whereIn("deviceId", [...deviceIds])
      .whereIn("status", ["receiving", "committing"])
      .andWhere("expiresAt", ">", now)
      .groupBy("deviceId")
      .count<{ deviceId: string; pendingCount: string | number }[]>("id as pendingCount")
      .sum<{ pendingBytes: string | number }>("receivedBytes as pendingBytes")
      .min("createdAt as oldestCreatedAt") as Array<{
        deviceId: string;
        pendingCount: string | number;
        pendingBytes: string | number;
        oldestCreatedAt: string | Date | null;
      }>;
    return new Map(rows.map(row => [row.deviceId, {
      pendingCount: Number(row.pendingCount ?? 0),
      pendingBytes: Number(row.pendingBytes ?? 0),
      oldestCreatedAt: row.oldestCreatedAt ? new Date(row.oldestCreatedAt) : undefined,
    }]));
  }

  async findChunk(transferId: string, sequence: number): Promise<ConnectedDeviceArtifactChunk | null> {
    const row = await this.knex("connected_device_artifact_chunks")
      .where({ transferId, sequence })
      .first();
    return row ? this.fromChunkRow(row) : null;
  }

  async recordChunk(input: {
    transferId: string;
    sequence: number;
    offset: number;
    byteCount: number;
    sha256: string;
    storageBucket: string;
    storageKey: string;
    now: Date;
  }): Promise<RecordArtifactChunkResult> {
    return this.knex.transaction(async trx => {
      let query = trx("connected_device_artifact_transfers").where({ id: input.transferId }).first();
      if (trx.client.config.client !== "sqlite3") query = query.forUpdate();
      const row = await query;
      if (!row) throw new Error("Artifact transfer was not found");
      const transfer = this.fromTransferRow(row);
      if (transfer.status !== "receiving" || transfer.expiresAt.getTime() <= input.now.getTime()) {
        return { state: "inactive", transfer };
      }
      const existingRow = await trx("connected_device_artifact_chunks")
        .where({ transferId: input.transferId, sequence: input.sequence })
        .first();
      if (existingRow) {
        const chunk = this.fromChunkRow(existingRow);
        const matches = chunk.offset === input.offset
          && chunk.byteCount === input.byteCount
          && chunk.sha256 === input.sha256
          && chunk.storageBucket === input.storageBucket
          && chunk.storageKey === input.storageKey;
        return matches
          ? { state: "duplicate", transfer, chunk }
          : { state: "conflict", transfer };
      }
      if (transfer.nextSequence !== input.sequence || transfer.receivedBytes !== input.offset) {
        return { state: "out_of_order", transfer };
      }
      if (input.offset + input.byteCount > transfer.size) return { state: "conflict", transfer };
      const chunk: ConnectedDeviceArtifactChunk = {
        transferId: input.transferId,
        sequence: input.sequence,
        offset: input.offset,
        byteCount: input.byteCount,
        sha256: input.sha256,
        storageBucket: input.storageBucket,
        storageKey: input.storageKey,
        createdAt: input.now,
      };
      await trx("connected_device_artifact_chunks").insert(this.toChunkRow(chunk));
      const rows = await trx("connected_device_artifact_transfers")
        .where({ id: input.transferId, status: "receiving", nextSequence: input.sequence, receivedBytes: input.offset })
        .update({
          nextSequence: input.sequence + 1,
          receivedBytes: input.offset + input.byteCount,
          updatedAt: input.now,
        })
        .returning("*");
      if (!rows[0]) throw new Error("Artifact transfer chunk claim was lost");
      return { state: "accepted", transfer: this.fromTransferRow(rows[0]), chunk };
    });
  }

  async listChunks(transferId: string): Promise<ConnectedDeviceArtifactChunk[]> {
    const rows = await this.knex("connected_device_artifact_chunks")
      .where({ transferId })
      .orderBy("sequence", "asc");
    return rows.map(row => this.fromChunkRow(row));
  }

  async deleteChunks(transferId: string): Promise<number> {
    return this.knex("connected_device_artifact_chunks").where({ transferId }).delete();
  }

  async claimCompletion(transferId: string, now: Date): Promise<ConnectedDeviceArtifactTransfer | null> {
    return this.knex.transaction(async trx => {
      let query = trx("connected_device_artifact_transfers").where({ id: transferId }).first();
      if (trx.client.config.client !== "sqlite3") query = query.forUpdate();
      const row = await query;
      if (!row) return null;
      const transfer = this.fromTransferRow(row);
      if (transfer.status === "committed") return transfer;
      if (transfer.status === "committing") return null;
      if (transfer.status !== "receiving" || transfer.expiresAt.getTime() <= now.getTime()) return null;
      const rows = await trx("connected_device_artifact_transfers")
        .where({ id: transferId, status: "receiving", receivedBytes: transfer.size })
        .update({ status: "committing", updatedAt: now })
        .returning("*");
      return rows[0] ? this.fromTransferRow(rows[0]) : null;
    });
  }

  async releaseCompletion(transferId: string, sanitizedError: string, now: Date): Promise<ConnectedDeviceArtifactTransfer | null> {
    const rows = await this.knex("connected_device_artifact_transfers")
      .where({ id: transferId, status: "committing" })
      .update({ status: "receiving", lastError: sanitizedError.slice(0, 240), updatedAt: now })
      .returning("*");
    return rows[0] ? this.fromTransferRow(rows[0]) : null;
  }

  async recordStagedMedia(transferId: string, mediaId: string, now: Date): Promise<ConnectedDeviceArtifactTransfer | null> {
    const rows = await this.knex("connected_device_artifact_transfers")
      .where({ id: transferId, status: "committing" })
      .andWhere(builder => builder.whereNull("stagedMediaId").orWhere("stagedMediaId", mediaId))
      .update({ stagedMediaId: mediaId, updatedAt: now })
      .returning("*");
    return rows[0] ? this.fromTransferRow(rows[0]) : null;
  }

  async clearStagedMedia(transferId: string, mediaId: string, now: Date): Promise<boolean> {
    const updated = await this.knex("connected_device_artifact_transfers")
      .where({ id: transferId, stagedMediaId: mediaId })
      .whereIn("status", ["rejected", "expired", "canceled"])
      .whereNull("mediaPublishedAt")
      .update({ stagedMediaId: null, updatedAt: now });
    return updated > 0;
  }

  async markCommitted(transferId: string, mediaId: string, completedAt: Date): Promise<ConnectedDeviceArtifactTransfer | null> {
    return this.knex.transaction(async trx => {
      const candidate = await trx("connected_device_artifact_transfers").where({ id: transferId }).first();
      if (!candidate) return null;
      let parentCommand: Record<string, unknown> | undefined;
      if (candidate.parentType === "command") {
        let commandQuery = trx("connected_device_commands")
          .where({ id: candidate.parentId, userId: candidate.userId, deviceId: candidate.deviceId })
          .first();
        if (trx.client.config.client !== "sqlite3") commandQuery = commandQuery.forUpdate();
        parentCommand = await commandQuery;
      }
      let transferQuery = trx("connected_device_artifact_transfers").where({ id: transferId }).first();
      if (trx.client.config.client !== "sqlite3") transferQuery = transferQuery.forUpdate();
      const row = await transferQuery;
      if (!row) return null;
      if (row.status === "committed" && row.mediaId === mediaId) return this.fromTransferRow(row);
      if (row.status !== "committing" || row.stagedMediaId !== mediaId) return null;
      if (row.parentType === "command") {
        if (!parentCommand || !["pending", "dispatched", "received"].includes(String(parentCommand.status))
          || new Date(String(parentCommand.expiresAt)).getTime() <= completedAt.getTime()) return null;
      }
      const rows = await trx("connected_device_artifact_transfers")
        .where({ id: transferId, status: "committing", stagedMediaId: mediaId })
        .update({ status: "committed", mediaId, lastError: null, completedAt, updatedAt: completedAt })
        .returning("*");
      return rows[0] ? this.fromTransferRow(rows[0]) : null;
    });
  }

  async markMediaPublished(transferId: string, publishedAt: Date): Promise<ConnectedDeviceArtifactTransfer | null> {
    const rows = await this.knex("connected_device_artifact_transfers")
      .where({ id: transferId, status: "committed" })
      .whereNotNull("mediaId")
      .update({ mediaPublishedAt: publishedAt, updatedAt: publishedAt })
      .returning("*");
    return rows[0] ? this.fromTransferRow(rows[0]) : null;
  }

  async markTerminal(
    transferId: string,
    status: "rejected" | "expired" | "canceled",
    sanitizedError: string | null,
    completedAt: Date,
  ): Promise<ConnectedDeviceArtifactTransfer | null> {
    const rows = await this.knex("connected_device_artifact_transfers")
      .where({ id: transferId })
      .whereNot("status", "committed")
      .update({ status, lastError: sanitizedError?.slice(0, 240) ?? null, completedAt, updatedAt: completedAt })
      .returning("*");
    return rows[0] ? this.fromTransferRow(rows[0]) : null;
  }

  async listExpired(now: Date, limit: number): Promise<ConnectedDeviceArtifactTransfer[]> {
    const rows = await this.knex("connected_device_artifact_transfers")
      .whereIn("status", ["receiving", "committing"])
      .andWhere("expiresAt", "<=", now)
      .orderBy("expiresAt", "asc")
      .limit(Math.max(1, limit));
    return rows.map(row => this.fromTransferRow(row));
  }

  async listCleanupCandidates(limit: number): Promise<ConnectedDeviceArtifactTransfer[]> {
    const rows = await this.knex("connected_device_artifact_transfers as transfers")
      .whereIn("transfers.status", ["committed", "rejected", "expired", "canceled"])
      .andWhere(builder => builder
        .whereExists(nested => nested
          .select(this.knex.raw("1"))
          .from("connected_device_artifact_chunks as chunks")
          .whereRaw("?? = ??", ["chunks.transferId", "transfers.id"]))
        .orWhere(nested => nested.whereNotNull("transfers.stagedMediaId").whereNull("transfers.mediaPublishedAt")))
      .orderBy("transfers.updatedAt", "asc")
      .limit(Math.max(1, limit))
      .select("transfers.*");
    return rows.map(row => this.fromTransferRow(row));
  }

  async listCancelableForParent(deviceId: string, parentType: "command" | "event", parentId: string): Promise<ConnectedDeviceArtifactTransfer[]> {
    const rows = await this.knex("connected_device_artifact_transfers")
      .where({ deviceId, parentType, parentId })
      .whereIn("status", ["receiving", "committing", "canceled"])
      .orderBy("createdAt", "asc");
    return rows.map(row => this.fromTransferRow(row));
  }

  private sameIntent(left: ConnectedDeviceArtifactTransfer, right: ConnectedDeviceArtifactTransfer): boolean {
    return left.userId === right.userId
      && left.deviceId === right.deviceId
      && left.transport === right.transport
      && left.purpose === right.purpose
      && left.contentType === right.contentType
      && left.size === right.size
      && left.sha256 === right.sha256
      && left.parentType === right.parentType
      && left.parentId === right.parentId;
  }

  private toTransferRow(value: ConnectedDeviceArtifactTransfer): Record<string, unknown> {
    return { ...value };
  }

  private fromTransferRow(row: any): ConnectedDeviceArtifactTransfer {
    return {
      ...row,
      size: Number(row.size),
      nextSequence: Number(row.nextSequence),
      receivedBytes: Number(row.receivedBytes),
      expiresAt: new Date(row.expiresAt),
      mediaPublishedAt: row.mediaPublishedAt ? new Date(row.mediaPublishedAt) : null,
      completedAt: row.completedAt ? new Date(row.completedAt) : null,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private toChunkRow(value: ConnectedDeviceArtifactChunk): Record<string, unknown> {
    return { ...value };
  }

  private fromChunkRow(row: any): ConnectedDeviceArtifactChunk {
    return {
      ...row,
      sequence: Number(row.sequence),
      offset: Number(row.offset),
      byteCount: Number(row.byteCount),
      createdAt: new Date(row.createdAt),
    };
  }
}
