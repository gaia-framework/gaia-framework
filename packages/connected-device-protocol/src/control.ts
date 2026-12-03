import {
  CONNECTED_DEVICE_PROTOCOL_FEATURES,
  ConnectedDeviceControlMessage,
  ConnectedDeviceProtocolFeature,
  JsonObject,
  JsonValue,
  RealtimeMediaLeaseControlMessage,
  RealtimeMediaStartControlMessage,
} from "./types.js";
import { validateProtocolId } from "./topics.js";

const CONTROL_MESSAGE_TYPES = new Set([
  "hello",
  "heartbeat",
  "presence",
  "device_event",
  "device_event_ack",
  "command",
  "command_receipt",
  "command_result",
  "command_cancellation",
  "command_cancellation_ack",
  "artifact_start",
  "artifact_cancel",
  "artifact_complete",
  "artifact_control",
  "capability_acceptance",
  "realtime_media_start",
  "realtime_media_start_ack",
  "realtime_media_lease",
  "realtime_media_state",
  "realtime_media_stop",
  "realtime_media_stop_ack",
]);
const MAX_CONTROL_BYTES = 64 * 1024;
const MAX_TIMESTAMP_SKEW_MS = 24 * 60 * 60 * 1000;
const DEVICE_EVENT_ACK_STATUSES = new Set(["accepted", "duplicate", "expired", "rejected"]);
const ARTIFACT_CONTROL_STATUSES = new Set(["accept", "chunk_ack", "committed", "rejected", "resume"]);
const COMMAND_CANCELLATION_STATUSES = new Set(["applied", "already_terminal", "not_active", "conflict"]);
const REALTIME_MEDIA_CONTROL_STATUSES = new Set(["accepted", "duplicate", "conflict", "rejected"]);
const REALTIME_MEDIA_SESSION_STATES = new Set(["starting", "live", "reconnecting", "stopping", "stopped", "failed", "expired"]);

export function encodeControlMessage(message: ConnectedDeviceControlMessage): Uint8Array {
  validateControlMessage(message);
  const encoded = new TextEncoder().encode(JSON.stringify(message));
  if (encoded.byteLength > MAX_CONTROL_BYTES) throw new Error("Connected-device control message is too large");
  return encoded;
}

export function decodeControlMessage(input: Uint8Array | string): ConnectedDeviceControlMessage {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_CONTROL_BYTES) {
    throw new Error("Connected-device control message size is invalid");
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("Connected-device control message is not valid UTF-8 JSON");
  }
  validateControlMessage(value);
  return value;
}

export function buildRealtimeMediaLeaseControlMessage(input: {
  messageId: string;
  sentAt: string;
  sessionId: string;
  revision: number;
  leaseExpiresAt: string;
  restartPublisher?: boolean;
}): RealtimeMediaLeaseControlMessage {
  const message: RealtimeMediaLeaseControlMessage = {
    type: "realtime_media_lease",
    messageId: input.messageId,
    sentAt: input.sentAt,
    expiresAt: input.leaseExpiresAt,
    payload: {
      sessionId: input.sessionId,
      revision: input.revision,
      leaseExpiresAt: input.leaseExpiresAt,
      ...(input.restartPublisher ? { restartPublisher: true } : {}),
    },
  };
  encodeControlMessage(message);
  return message;
}

export function validateControlMessage(value: unknown): asserts value is ConnectedDeviceControlMessage {
  const message = requireJsonObject(value, "control message");
  assertExactKeys(message, ["type", "messageId", "sentAt", "expiresAt", "protocol", "payload"], "envelope");
  if (typeof message.type !== "string" || !CONTROL_MESSAGE_TYPES.has(message.type)) {
    throw new Error("Connected-device control message type is invalid");
  }
  validateProtocolId(requireString(message.messageId, "messageId"), "message ID");
  validateTimestamp(
    requireString(message.sentAt, "sentAt"),
    "sentAt",
    message.type === "presence" && (message.payload as JsonObject | undefined)?.state === "offline",
  );
  requireJsonObject(message.payload, "payload");
  validateTypeSpecificMessage(message);
}

export function negotiateProtocolFeatures(
  requested: readonly string[],
  supported: readonly ConnectedDeviceProtocolFeature[] = CONNECTED_DEVICE_PROTOCOL_FEATURES,
): ConnectedDeviceProtocolFeature[] {
  if (!Array.isArray(requested) || requested.some(value => typeof value !== "string")) {
    throw new Error("Connected-device protocol features are invalid");
  }
  const supportedSet = new Set(supported);
  const result = requested.filter((value): value is ConnectedDeviceProtocolFeature => supportedSet.has(value as ConnectedDeviceProtocolFeature));
  return [...new Set(result)];
}

function validateTypeSpecificMessage(message: JsonObject): void {
  const type = message.type as string;
  const payload = message.payload as JsonObject;
  assertExactKeys(payload, PAYLOAD_KEYS[type] ?? [], `${type} payload`);
  TYPE_VALIDATORS[type]?.(message, payload);
  validateJsonValue(payload);
}

type TypeValidator = (message: JsonObject, payload: JsonObject) => void;

const TYPE_VALIDATORS: Readonly<Record<string, TypeValidator>> = {
  hello: validateHello,
  presence: (_message, payload) => {
    if (payload.state !== "online" && payload.state !== "offline") {
      throw new Error("Connected-device presence state is invalid");
    }
    validateProtocolId(requireString(payload.sessionId, "sessionId"), "session ID");
  },
  device_event: (_message, payload) => validateSourceEventId(payload),
  device_event_ack: (_message, payload) => {
    validateSourceEventId(payload);
    validateStringMember(payload.status, DEVICE_EVENT_ACK_STATUSES, "Device-event acknowledgment status");
  },
  command: validateCommand,
  command_receipt: (_message, payload) => validateCommandId(payload),
  command_result: validateCommandResult,
  command_cancellation: (_message, payload) => validateCommandCancellation(payload),
  command_cancellation_ack: (_message, payload) => {
    validateCommandCancellation(payload);
    validateStringMember(payload.status, COMMAND_CANCELLATION_STATUSES, "Command cancellation status");
  },
  artifact_start: validateArtifactStart,
  artifact_cancel: (_message, payload) => validateTransferId(payload),
  artifact_complete: (_message, payload) => validateTransferId(payload),
  artifact_control: validateArtifactControl,
  capability_acceptance: validateCapabilityAcceptance,
  realtime_media_start: validateRealtimeMediaStart,
  realtime_media_start_ack: (_message, payload) => validateRealtimeMediaAcknowledgment(payload, true),
  realtime_media_lease: (message, payload) => {
    validateRealtimeMediaIdentity(payload);
    validateTimestamp(requireString(message.expiresAt, "expiresAt"), "expiresAt");
    validateTimestamp(requireString(payload.leaseExpiresAt, "leaseExpiresAt"), "leaseExpiresAt");
    if (payload.restartPublisher !== undefined && typeof payload.restartPublisher !== "boolean") {
      throw new Error("Realtime-media publisher restart hint is invalid");
    }
  },
  realtime_media_state: (_message, payload) => {
    validateRealtimeMediaIdentity(payload);
    validateStringMember(payload.state, REALTIME_MEDIA_SESSION_STATES, "Realtime-media state");
    validateTimestamp(requireString(payload.observedAt, "observedAt"), "observedAt");
    if (payload.reason !== undefined) requireString(payload.reason, "reason");
  },
  realtime_media_stop: (_message, payload) => {
    validateRealtimeMediaIdentity(payload);
    if (payload.reason !== undefined) requireString(payload.reason, "reason");
  },
  realtime_media_stop_ack: (_message, payload) => validateRealtimeMediaAcknowledgment(payload, false),
};

function validateRealtimeMediaIdentity(payload: JsonObject): void {
  validateProtocolId(requireString(payload.sessionId, "sessionId"), "realtime-media session ID");
  if (!Number.isSafeInteger(payload.revision) || Number(payload.revision) < 1) {
    throw new Error("Realtime-media revision is invalid");
  }
}

export function canonicalizeRealtimeMediaStart(
  payload: Pick<
    RealtimeMediaStartControlMessage["payload"],
    "sessionId" | "revision" | "sourceId" | "profileId" | "leaseExpiresAt" | "grant"
  >,
): string {
  return JSON.stringify([
    payload.sessionId,
    payload.revision,
    payload.sourceId,
    payload.profileId,
    payload.leaseExpiresAt,
    payload.grant.mode,
    payload.grant.endpoint,
    payload.grant.bearerToken,
    payload.grant.expiresAt,
  ]);
}

function validateRealtimeMediaStart(message: JsonObject, payload: JsonObject): void {
  validateRealtimeMediaIdentity(payload);
  validateProtocolId(requireString(payload.sourceId, "sourceId"), "realtime-media source ID");
  validateProtocolId(requireString(payload.profileId, "profileId"), "realtime-media profile ID");
  validateTimestamp(requireString(message.expiresAt, "expiresAt"), "expiresAt");
  validateTimestamp(requireString(payload.leaseExpiresAt, "leaseExpiresAt"), "leaseExpiresAt");
  validateSha256(payload.controlHash, "controlHash");
  const grant = requireJsonObject(payload.grant, "realtime-media grant");
  assertExactKeys(grant, ["mode", "endpoint", "bearerToken", "expiresAt"], "realtime-media grant");
  if (grant.mode !== "whip") throw new Error("Realtime-media publisher mode is invalid");
  const endpoint = requireString(grant.endpoint, "endpoint");
  if (!/^https?:\/\//i.test(endpoint) || endpoint.length > 2_048) throw new Error("Realtime-media endpoint is invalid");
  const bearerToken = requireString(grant.bearerToken, "bearerToken");
  if (bearerToken.length > 16_384) throw new Error("Realtime-media bearer token is invalid");
  validateTimestamp(requireString(grant.expiresAt, "grant expiresAt"), "grant expiresAt");
}

function validateRealtimeMediaAcknowledgment(payload: JsonObject, includeHash: boolean): void {
  validateRealtimeMediaIdentity(payload);
  if (includeHash) validateSha256(payload.controlHash, "controlHash");
  validateStringMember(payload.status, REALTIME_MEDIA_CONTROL_STATUSES, "Realtime-media acknowledgment status");
}

function validateHello(message: JsonObject): void {
  const protocol = requireJsonObject(message.protocol, "protocol");
  assertExactKeys(protocol, ["version", "features"], "protocol descriptor");
  if (protocol.version !== 1) throw new Error("Connected-device protocol version is unsupported");
  if (!Array.isArray(protocol.features) || protocol.features.some(item => typeof item !== "string")) {
    throw new Error("Connected-device protocol features are invalid");
  }
}

function validateSourceEventId(payload: JsonObject): void {
  validateProtocolId(requireString(payload.sourceEventId, "sourceEventId"), "source event ID");
}

function validateCommandId(payload: JsonObject): void {
  validateProtocolId(requireString(payload.commandId, "commandId"), "command ID");
}

function validateCommand(message: JsonObject, payload: JsonObject): void {
  validateCommandId(payload);
  validateProtocolId(requireString(payload.action, "action"), "action");
  validateSha256(payload.commandHash, "commandHash");
  validateTimestamp(requireString(message.expiresAt, "expiresAt"), "expiresAt");
}

function validateCommandResult(_message: JsonObject, payload: JsonObject): void {
  validateCommandId(payload);
  validateSha256(payload.commandHash, "commandHash");
  if (payload.certainty !== "known" && payload.certainty !== "outcome_unknown") throw new Error("Command certainty is invalid");
  if (typeof payload.success !== "boolean") throw new Error("Command success is invalid");
}

function validateCommandCancellation(payload: JsonObject): void {
  validateCommandId(payload);
  validateSha256(payload.commandHash, "commandHash");
}

function validateTransferId(payload: JsonObject): void {
  validateProtocolId(requireString(payload.transferId, "transferId"), "artifact transfer ID");
}

function validateArtifactStart(_message: JsonObject, payload: JsonObject): void {
  validateTransferId(payload);
  validateProtocolId(requireString(payload.purpose, "purpose"), "artifact purpose");
  validateContentType(payload.contentType);
  if (!Number.isSafeInteger(payload.size) || Number(payload.size) < 0) throw new Error("Artifact size is invalid");
  validateSha256(payload.sha256, "sha256");
  const parent = requireJsonObject(payload.parent, "artifact parent");
  assertExactKeys(parent, ["type", "id"], "artifact parent");
  if (parent.type !== "command" && parent.type !== "event") throw new Error("Artifact parent type is invalid");
  validateProtocolId(requireString(parent.id, "artifact parent ID"), "artifact parent ID");
}

function validateArtifactControl(_message: JsonObject, payload: JsonObject): void {
  validateTransferId(payload);
  validateStringMember(payload.status, ARTIFACT_CONTROL_STATUSES, "Artifact control status");
  for (const field of ["nextSequence", "receivedBytes", "sequence", "size"] as const) {
    validateOptionalNonNegativeInteger(payload[field], field);
  }
  for (const field of ["mediaId", "reason"] as const) {
    if (payload[field] !== undefined) requireString(payload[field], field);
  }
  if (payload.contentType !== undefined) validateContentType(payload.contentType);
  if (payload.expiresAt !== undefined) validateTimestamp(requireString(payload.expiresAt, "expiresAt"), "expiresAt");
}

function validateOptionalNonNegativeInteger(value: JsonValue | undefined, field: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || Number(value) < 0)) {
    throw new Error(`Artifact ${field} is invalid`);
  }
}

function validateContentType(value: JsonValue | undefined): void {
  if (!/^[-\w.+]+\/[-\w.+]+$/.test(requireString(value, "contentType"))) {
    throw new Error("Artifact content type is invalid");
  }
}

function validateCapabilityAcceptance(_message: JsonObject, payload: JsonObject): void {
  if (payload.kind !== "registered" && payload.kind !== "capability_snapshot") {
    throw new Error("Capability acceptance kind is invalid");
  }
  validateArtifactChunkBytes(payload.artifactChunkBytes);
}

function validateArtifactChunkBytes(value: JsonValue | undefined): void {
  if (value === undefined) return;
  if (!Number.isSafeInteger(value) || Number(value) < 4_096 || Number(value) > 1024 * 1024) {
    throw new Error("Artifact chunk limit is invalid");
  }
}

function validateStringMember(value: JsonValue | undefined, allowed: ReadonlySet<string>, label: string): void {
  if (typeof value !== "string" || !allowed.has(value)) throw new Error(`${label} is invalid`);
}

function requireJsonObject(value: unknown, label: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as JsonObject;
}

function requireString(value: JsonValue | undefined, label: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${label} is invalid`);
  }
  return value;
}

function validateTimestamp(value: string, label: string, allowHistorical = false): void {
  const timestamp = Date.parse(value);
  const age = Date.now() - timestamp;
  if (!Number.isFinite(timestamp) || age < -MAX_TIMESTAMP_SKEW_MS || (!allowHistorical && age > MAX_TIMESTAMP_SKEW_MS)) {
    throw new Error(`${label} is invalid`);
  }
}

const PAYLOAD_KEYS: Readonly<Record<string, readonly string[]>> = {
  hello: ["sessionId", "connectionId", "ownerGeneration", "deviceId", "deviceName", "deviceKind", "identityMode", "transport", "physicalLink", "parentDeviceId", "gatewayDeviceId", "components", "platform", "allowedRoots", "workingDirectory", "permissions", "runtime", "client", "supportedActions", "actionDescriptors", "actionAvailability", "supportedEvents", "eventDescriptors", "eventDeliveryHealth", "realtimeMediaSources"],
  heartbeat: ["kind", "deviceId", "sessionId", "timestamp", "sequence", "eventDeliveryHealth", "snapshot"],
  presence: ["state", "sessionId"],
  device_event: ["event", "sourceEventId", "payload", "severity", "occurredAt", "streamKey", "deliveryMode"],
  device_event_ack: ["sourceEventId", "status"],
  command: ["commandId", "action", "commandHash", "arguments"],
  command_receipt: ["commandId"],
  command_result: ["commandId", "commandHash", "certainty", "success", "action", "result", "error"],
  command_cancellation: ["commandId", "commandHash"],
  command_cancellation_ack: ["commandId", "commandHash", "status"],
  artifact_start: ["transferId", "purpose", "contentType", "size", "sha256", "parent"],
  artifact_cancel: ["transferId"],
  artifact_complete: ["transferId"],
  artifact_control: ["transferId", "status", "nextSequence", "receivedBytes", "sequence", "mediaId", "contentType", "size", "expiresAt", "reason"],
  capability_acceptance: ["kind", "deviceId", "features", "eventAcknowledgments", "artifactChunkBytes", "snapshotVersion", "correlationId"],
  realtime_media_start: ["sessionId", "revision", "sourceId", "profileId", "leaseExpiresAt", "controlHash", "grant"],
  realtime_media_start_ack: ["sessionId", "revision", "controlHash", "status"],
  realtime_media_lease: ["sessionId", "revision", "leaseExpiresAt", "restartPublisher"],
  realtime_media_state: ["sessionId", "revision", "state", "observedAt", "reason"],
  realtime_media_stop: ["sessionId", "revision", "reason"],
  realtime_media_stop_ack: ["sessionId", "revision", "status"],
};

function validateSha256(value: JsonValue | undefined, label: string): void {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) throw new Error(`${label} is invalid`);
}

function validateJsonValue(value: JsonValue, depth = 0): void {
  if (depth > 16) throw new Error("Connected-device JSON nesting is too deep");
  if (typeof value === "number") validateJsonNumber(value);
  if (typeof value === "string") validateJsonString(value);
  if (Array.isArray(value)) {
    validateJsonArray(value as readonly JsonValue[], depth);
  } else if (typeof value === "object" && value !== null) {
    validateJsonObject(value as JsonObject, depth);
  }
}

function validateJsonNumber(value: number): void {
  if (!Number.isFinite(value)) throw new Error("Connected-device JSON contains a nonfinite number");
}

function validateJsonString(value: string): void {
  if (value.length > 32_768 || hasForbiddenJsonControlCharacter(value)) {
    throw new Error("Connected-device JSON string is invalid");
  }
}

function hasForbiddenJsonControlCharacter(value: string): boolean {
  return [...value].some(character => {
    const code = character.codePointAt(0);
    return code === 0 || code === 127;
  });
}

function validateJsonArray(value: readonly JsonValue[], depth: number): void {
  if (value.length > 1_000) throw new Error("Connected-device JSON array is too large");
  value.forEach(item => validateJsonValue(item, depth + 1));
}

function validateJsonObject(value: JsonObject, depth: number): void {
  const entries = Object.entries(value);
  if (entries.length > 1_000) throw new Error("Connected-device JSON object is too large");
  for (const [key, item] of entries) {
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(key)) throw new Error("Connected-device JSON key is invalid");
    validateJsonValue(item, depth + 1);
  }
}

function assertExactKeys(value: JsonObject, allowedKeys: readonly string[], label: string): void {
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`Connected-device control message ${label} contains unknown field: ${key}`);
  }
}
