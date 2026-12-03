export const CONNECTED_DEVICE_PROTOCOL_VERSION = 1 as const;

export const CONNECTED_DEVICE_PROTOCOL_FEATURES = [
  "device_event_ack",
  "command_deduplication",
  "command_cancellation_ack",
  "artifact_transfer_v1",
  "realtime_media_v1",
] as const;

export type ConnectedDeviceProtocolFeature = typeof CONNECTED_DEVICE_PROTOCOL_FEATURES[number];
export type ConnectedDeviceTransportKind = "local_agent_websocket" | "mqtt";
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | readonly JsonValue[];
export interface JsonObject { readonly [key: string]: JsonValue; }

export interface ConnectedDeviceProtocolDescriptor {
  version: typeof CONNECTED_DEVICE_PROTOCOL_VERSION;
  features: readonly ConnectedDeviceProtocolFeature[];
}

export type DeviceEventAcknowledgmentStatus = "accepted" | "duplicate" | "expired" | "rejected";
export type DeviceCommandOutcomeCertainty = "known" | "outcome_unknown";
export type DeviceCommandCancellationStatus = "applied" | "already_terminal" | "not_active" | "conflict";
export type RealtimeMediaKind = "video" | "audio";
export type RealtimeMediaPublisherMode = "whip";
export type RealtimeMediaCodec = "h264" | "opus";
export type RealtimeMediaSessionState =
  | "starting"
  | "live"
  | "reconnecting"
  | "stopping"
  | "stopped"
  | "failed"
  | "expired";
export type RealtimeMediaControlStatus = "accepted" | "duplicate" | "conflict" | "rejected";

export interface RealtimeMediaProfile {
  id: string;
  kind: RealtimeMediaKind;
  codec: RealtimeMediaCodec;
  width?: number;
  height?: number;
  framesPerSecond?: number;
  bitrateBps?: number;
  sampleRate?: number;
  channels?: number;
}

export interface RealtimeMediaSourceDescriptor {
  sourceId: string;
  label?: string;
  kinds: readonly RealtimeMediaKind[];
  profiles: readonly RealtimeMediaProfile[];
  publisherModes: readonly RealtimeMediaPublisherMode[];
  interactive?: boolean;
}

export interface RealtimeMediaWhipGrant {
  mode: "whip";
  endpoint: string;
  bearerToken: string;
  expiresAt: string;
}

export interface DeviceHelloControlMessage {
  type: "hello";
  messageId: string;
  sentAt: string;
  protocol: ConnectedDeviceProtocolDescriptor;
  payload: JsonObject;
}

export interface DeviceHeartbeatControlMessage {
  type: "heartbeat";
  messageId: string;
  sentAt: string;
  payload: JsonObject;
}

export interface DevicePresenceControlMessage {
  type: "presence";
  messageId: string;
  sentAt: string;
  payload: JsonObject & {
    state: "online" | "offline";
    sessionId: string;
  };
}

export interface DeviceEventControlMessage {
  type: "device_event";
  messageId: string;
  sentAt: string;
  payload: JsonObject & { sourceEventId: string };
}

export interface DeviceEventAcknowledgmentControlMessage {
  type: "device_event_ack";
  messageId: string;
  sentAt: string;
  payload: JsonObject & {
    sourceEventId: string;
    status: DeviceEventAcknowledgmentStatus;
  };
}

export interface DeviceCommandControlMessage {
  type: "command";
  messageId: string;
  sentAt: string;
  expiresAt: string;
  payload: JsonObject & {
    commandId: string;
    action: string;
    commandHash: string;
  };
}

export interface DeviceCommandReceiptControlMessage {
  type: "command_receipt";
  messageId: string;
  sentAt: string;
  payload: JsonObject & { commandId: string };
}

export interface DeviceCommandResultControlMessage {
  type: "command_result";
  messageId: string;
  sentAt: string;
  payload: JsonObject & {
    commandId: string;
    commandHash: string;
    certainty: DeviceCommandOutcomeCertainty;
    success: boolean;
  };
}

export interface DeviceCommandCancellationControlMessage {
  type: "command_cancellation";
  messageId: string;
  sentAt: string;
  payload: JsonObject & { commandId: string; commandHash: string };
}

export interface DeviceCommandCancellationAcknowledgmentControlMessage {
  type: "command_cancellation_ack";
  messageId: string;
  sentAt: string;
  payload: JsonObject & {
    commandId: string;
    commandHash: string;
    status: DeviceCommandCancellationStatus;
  };
}

export type ArtifactControlStatus =
  | "accept"
  | "chunk_ack"
  | "committed"
  | "rejected"
  | "resume";

export interface DeviceArtifactStartControlMessage {
  type: "artifact_start";
  messageId: string;
  sentAt: string;
  payload: JsonObject & {
    transferId: string;
    purpose: string;
    contentType: string;
    size: number;
    sha256: string;
    parent: JsonObject & { type: "command" | "event"; id: string };
  };
}

export interface DeviceArtifactCompleteControlMessage {
  type: "artifact_complete";
  messageId: string;
  sentAt: string;
  payload: JsonObject & { transferId: string };
}

export interface DeviceArtifactCancelControlMessage {
  type: "artifact_cancel";
  messageId: string;
  sentAt: string;
  payload: JsonObject & { transferId: string };
}

export interface DeviceArtifactControlMessage {
  type: "artifact_control";
  messageId: string;
  sentAt: string;
  payload: JsonObject & {
    transferId: string;
    status: ArtifactControlStatus;
    nextSequence?: number;
    receivedBytes?: number;
    sequence?: number;
    mediaId?: string;
    contentType?: string;
    size?: number;
    expiresAt?: string;
    reason?: string;
  };
}

export interface DeviceCapabilityAcceptanceControlMessage {
  type: "capability_acceptance";
  messageId: string;
  sentAt: string;
  payload: JsonObject & {
    kind: "registered" | "capability_snapshot";
    deviceId?: string;
    features?: readonly ConnectedDeviceProtocolFeature[];
    eventAcknowledgments?: boolean;
    artifactChunkBytes?: number;
    snapshotVersion?: number;
    correlationId?: string;
  };
}

export interface RealtimeMediaStartControlMessage {
  type: "realtime_media_start";
  messageId: string;
  sentAt: string;
  expiresAt: string;
  payload: JsonObject & {
    sessionId: string;
    revision: number;
    sourceId: string;
    profileId: string;
    leaseExpiresAt: string;
    controlHash: string;
    grant: JsonObject & RealtimeMediaWhipGrant;
  };
}

export interface RealtimeMediaStartAcknowledgmentControlMessage {
  type: "realtime_media_start_ack";
  messageId: string;
  sentAt: string;
  payload: JsonObject & {
    sessionId: string;
    revision: number;
    controlHash: string;
    status: RealtimeMediaControlStatus;
  };
}

export interface RealtimeMediaLeaseControlMessage {
  type: "realtime_media_lease";
  messageId: string;
  sentAt: string;
  expiresAt: string;
  payload: JsonObject & {
    sessionId: string;
    revision: number;
    leaseExpiresAt: string;
    restartPublisher?: boolean;
  };
}

export interface RealtimeMediaStateControlMessage {
  type: "realtime_media_state";
  messageId: string;
  sentAt: string;
  payload: JsonObject & {
    sessionId: string;
    revision: number;
    state: RealtimeMediaSessionState;
    observedAt: string;
    reason?: string;
  };
}

export interface RealtimeMediaStopControlMessage {
  type: "realtime_media_stop";
  messageId: string;
  sentAt: string;
  payload: JsonObject & {
    sessionId: string;
    revision: number;
    reason?: string;
  };
}

export interface RealtimeMediaStopAcknowledgmentControlMessage {
  type: "realtime_media_stop_ack";
  messageId: string;
  sentAt: string;
  payload: JsonObject & {
    sessionId: string;
    revision: number;
    status: RealtimeMediaControlStatus;
  };
}

export type ConnectedDeviceUplinkControlMessage =
  | DeviceHelloControlMessage
  | DeviceHeartbeatControlMessage
  | DevicePresenceControlMessage
  | DeviceEventControlMessage
  | DeviceCommandReceiptControlMessage
  | DeviceCommandResultControlMessage
  | DeviceCommandCancellationAcknowledgmentControlMessage
  | DeviceArtifactStartControlMessage
  | DeviceArtifactCancelControlMessage
  | DeviceArtifactCompleteControlMessage
  | RealtimeMediaStartAcknowledgmentControlMessage
  | RealtimeMediaStateControlMessage
  | RealtimeMediaStopAcknowledgmentControlMessage;

export type ConnectedDeviceDownlinkControlMessage =
  | DeviceEventAcknowledgmentControlMessage
  | DeviceCommandControlMessage
  | DeviceCommandCancellationControlMessage
  | DeviceArtifactControlMessage
  | DeviceCapabilityAcceptanceControlMessage
  | RealtimeMediaStartControlMessage
  | RealtimeMediaLeaseControlMessage
  | RealtimeMediaStopControlMessage;

export type ConnectedDeviceControlMessage =
  | ConnectedDeviceUplinkControlMessage
  | ConnectedDeviceDownlinkControlMessage;

export interface ArtifactChunkFrame {
  transferId: string;
  sequence: number;
  offset: number;
  sha256: string;
  bytes: Uint8Array;
}
