import type { ConnectedDeviceTransport } from "./ConnectedDevice.js";

export type ConnectedDeviceArtifactStatus =
  | "receiving"
  | "committing"
  | "committed"
  | "rejected"
  | "expired"
  | "canceled";

export interface ConnectedDeviceArtifactTransfer {
  id: string;
  userId: string;
  deviceId: string;
  connectionId?: string | null;
  transport: ConnectedDeviceTransport;
  purpose: string;
  contentType: string;
  size: number;
  sha256: string;
  status: ConnectedDeviceArtifactStatus;
  parentType: "command" | "event";
  parentId: string;
  nextSequence: number;
  receivedBytes: number;
  stagingPrefix: string;
  stagedMediaId?: string | null;
  mediaId?: string | null;
  mediaPublishedAt?: Date | null;
  lastError?: string | null;
  expiresAt: Date;
  completedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConnectedDeviceArtifactChunk {
  transferId: string;
  sequence: number;
  offset: number;
  byteCount: number;
  sha256: string;
  storageBucket: string;
  storageKey: string;
  createdAt: Date;
}
