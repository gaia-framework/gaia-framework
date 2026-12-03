export const REALTIME_MEDIA_SESSION_STATES = [
  "requested", "provisioning", "starting", "live", "reconnecting",
  "stopping", "stopped", "failed", "expired",
] as const;

export type RealtimeMediaSessionState = typeof REALTIME_MEDIA_SESSION_STATES[number];

export const REALTIME_MEDIA_RECORDING_STATES = [
  "requested", "starting", "recording", "finalizing", "ready", "failed", "canceled", "expired",
] as const;

export type RealtimeMediaRecordingState = typeof REALTIME_MEDIA_RECORDING_STATES[number];

export interface RealtimeMediaSession {
  id: string;
  userId: string;
  deviceId: string;
  sourceId: string;
  profileId: string;
  transport: "local_agent_websocket" | "mqtt";
  state: RealtimeMediaSessionState;
  revision: number;
  controlRevision: number;
  provider: "livekit";
  providerRoomId?: string | null;
  providerIngressId?: string | null;
  providerParticipantId?: string | null;
  activeSourceKey?: string | null;
  idempotencyKey: string;
  leaseExpiresAt: Date;
  maximumEndsAt: Date;
  failureCode?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RealtimeMediaRecording {
  id: string;
  userId: string;
  sessionId: string;
  state: RealtimeMediaRecordingState;
  revision: number;
  providerEgressId?: string | null;
  providerCleanupPending: boolean;
  stagingObjectKey?: string | null;
  mediaId?: string | null;
  activeSessionKey?: string | null;
  idempotencyKey?: string | null;
  requestedDurationSeconds?: number | null;
  interrupted: boolean;
  expiresAt: Date;
  failureCode?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RealtimeMediaAnalysis {
  id: string;
  userId: string;
  sessionId: string;
  state: "queued" | "sampling" | "running" | "completed" | "failed" | "canceled";
  prompt: string;
  frameCount: number;
  retainEvidence: boolean;
  conversationId?: string | null;
  idempotencyKey?: string | null;
  ephemeralMediaIds: string[];
  runId?: string | null;
  activeSessionKey?: string | null;
  failureCode?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RealtimeMediaSnapshotReceipt {
  id: string;
  userId: string;
  sessionId: string;
  idempotencyKey: string;
  state: "capturing" | "ready" | "failed";
  mediaId?: string | null;
  mimeType?: string | null;
  fileSize?: number | null;
  width?: number | null;
  height?: number | null;
  failureCode?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function isRealtimeMediaSessionTerminal(state: RealtimeMediaSessionState): boolean {
  return state === "stopped" || state === "failed" || state === "expired";
}

const DEVICE_SESSION_TRANSITIONS: Readonly<Record<RealtimeMediaSessionState, ReadonlySet<RealtimeMediaSessionState>>> = {
  requested: new Set(["requested"]),
  provisioning: new Set(["provisioning"]),
  starting: new Set(["starting", "live", "reconnecting", "stopping", "stopped", "failed", "expired"]),
  live: new Set(["live", "reconnecting", "stopping", "stopped", "failed", "expired"]),
  reconnecting: new Set(["reconnecting", "live", "stopping", "stopped", "failed", "expired"]),
  stopping: new Set(["stopping", "stopped", "failed", "expired"]),
  stopped: new Set(["stopped"]),
  failed: new Set(["failed"]),
  expired: new Set(["expired"]),
};

export function canAcceptRealtimeMediaDeviceState(
  current: RealtimeMediaSessionState,
  next: RealtimeMediaSessionState,
): boolean {
  return DEVICE_SESSION_TRANSITIONS[current].has(next);
}
