import type {
  ConnectedDeviceArtifactChunk,
  ConnectedDeviceArtifactTransfer,
} from "../../entities/ConnectedDeviceArtifact.js";

export type CreateArtifactTransferResult =
  | { state: "created" | "existing"; transfer: ConnectedDeviceArtifactTransfer }
  | { state: "conflict"; transfer: ConnectedDeviceArtifactTransfer };

export type RecordArtifactChunkResult =
  | { state: "accepted" | "duplicate"; transfer: ConnectedDeviceArtifactTransfer; chunk: ConnectedDeviceArtifactChunk }
  | { state: "conflict" | "out_of_order" | "inactive"; transfer: ConnectedDeviceArtifactTransfer };

export interface ConnectedDeviceArtifactHealth {
  pendingCount: number;
  pendingBytes: number;
  oldestCreatedAt?: Date;
}

export interface ConnectedDeviceArtifactRepository {
  createOrGetTransfer(transfer: ConnectedDeviceArtifactTransfer): Promise<CreateArtifactTransferResult>;
  findTransfer(transferId: string): Promise<ConnectedDeviceArtifactTransfer | null>;
  countActiveTransfers(deviceId: string, now: Date): Promise<number>;
  summarizeActiveTransfers(
    userId: string,
    deviceIds: readonly string[],
    now: Date,
  ): Promise<Map<string, ConnectedDeviceArtifactHealth>>;
  findChunk(transferId: string, sequence: number): Promise<ConnectedDeviceArtifactChunk | null>;
  recordChunk(input: {
    transferId: string;
    sequence: number;
    offset: number;
    byteCount: number;
    sha256: string;
    storageBucket: string;
    storageKey: string;
    now: Date;
  }): Promise<RecordArtifactChunkResult>;
  listChunks(transferId: string): Promise<ConnectedDeviceArtifactChunk[]>;
  deleteChunks(transferId: string): Promise<number>;
  claimCompletion(transferId: string, now: Date): Promise<ConnectedDeviceArtifactTransfer | null>;
  releaseCompletion(transferId: string, sanitizedError: string, now: Date): Promise<ConnectedDeviceArtifactTransfer | null>;
  recordStagedMedia(transferId: string, mediaId: string, now: Date): Promise<ConnectedDeviceArtifactTransfer | null>;
  clearStagedMedia(transferId: string, mediaId: string, now: Date): Promise<boolean>;
  markCommitted(transferId: string, mediaId: string, completedAt: Date): Promise<ConnectedDeviceArtifactTransfer | null>;
  markMediaPublished(transferId: string, publishedAt: Date): Promise<ConnectedDeviceArtifactTransfer | null>;
  markTerminal(
    transferId: string,
    status: "rejected" | "expired" | "canceled",
    sanitizedError: string | null,
    completedAt: Date,
  ): Promise<ConnectedDeviceArtifactTransfer | null>;
  listExpired(now: Date, limit: number): Promise<ConnectedDeviceArtifactTransfer[]>;
  listCleanupCandidates(limit: number): Promise<ConnectedDeviceArtifactTransfer[]>;
  listCancelableForParent(deviceId: string, parentType: "command" | "event", parentId: string): Promise<ConnectedDeviceArtifactTransfer[]>;
}
