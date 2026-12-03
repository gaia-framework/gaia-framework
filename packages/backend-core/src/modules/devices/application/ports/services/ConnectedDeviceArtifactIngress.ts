import type { ConnectedDeviceTransport } from "../../../domain/entities/ConnectedDevice.js";

export interface AuthenticatedArtifactContext {
  userId: string;
  deviceId: string;
  sessionId: string;
  connectionId?: string | null;
  transport: ConnectedDeviceTransport;
}

export interface AuthenticatedArtifactStart extends AuthenticatedArtifactContext {
  transferId: string;
  purpose: string;
  contentType: string;
  size: number;
  sha256: string;
  parent: { type: "command" | "event"; id: string };
}

export interface AuthenticatedArtifactChunk extends AuthenticatedArtifactContext {
  transferId: string;
  sequence: number;
  offset: number;
  sha256: string;
  bytes: Buffer;
}

export interface AuthenticatedArtifactCompletion extends AuthenticatedArtifactContext {
  transferId: string;
}

export type ArtifactStartResult =
  | { status: "accept" | "resume"; nextSequence: number; receivedBytes: number; expiresAt: string }
  | { status: "rejected"; reason: string };

export type ArtifactChunkResult =
  | { status: "chunk_ack"; sequence: number; nextSequence: number; receivedBytes: number }
  | { status: "rejected" | "resume"; nextSequence?: number; receivedBytes?: number; reason: string };

export type ArtifactCommitResult =
  | { status: "committed"; mediaId: string; contentType: string; size: number }
  | { status: "rejected" | "resume"; nextSequence?: number; receivedBytes?: number; reason: string };

export interface ConnectedDeviceArtifactIngress {
  capabilities(): Readonly<{ maximumChunkBytes: number }>;
  start(input: AuthenticatedArtifactStart): Promise<ArtifactStartResult>;
  acceptChunk(input: AuthenticatedArtifactChunk): Promise<ArtifactChunkResult>;
  complete(input: AuthenticatedArtifactCompletion): Promise<ArtifactCommitResult>;
  cancel(input: AuthenticatedArtifactCompletion): Promise<void>;
  cancelForCommand(userId: string, deviceId: string, commandId: string): Promise<number>;
  cleanupExpired(limit?: number): Promise<number>;
}
