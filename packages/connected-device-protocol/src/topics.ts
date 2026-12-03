const DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROOT_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SHARED_SUBSCRIPTION_GROUP_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export interface ConnectedDeviceMqttTopics {
  upLifecycle: string;
  upEvents: string;
  upCommandResults: string;
  upArtifactsControl: string;
  upRealtimeMedia: string;
  upArtifactChunk(transferId: string, sequence: number): string;
  downControl: string;
  downEventAcknowledgments: string;
  downCommands: string;
  downArtifactsControl: string;
  downRealtimeMedia: string;
}

export function normalizeMqttTopicRoot(value: string): string {
  const normalized = trimBoundarySlashes(value.trim()).toLowerCase();
  const segments = normalized.split("/");
  if (segments.length === 0 || segments.some(segment => !ROOT_SEGMENT_PATTERN.test(segment))) {
    throw new Error("MQTT topic root must contain lowercase ASCII segments without wildcards");
  }
  return segments.join("/");
}

export function validateDeviceId(deviceId: string): string {
  if (!DEVICE_ID_PATTERN.test(deviceId)) {
    throw new Error("Connected-device ID must be a UUID");
  }
  return deviceId.toLowerCase();
}

export function buildConnectedDeviceMqttTopics(topicRoot: string, deviceId: string): ConnectedDeviceMqttTopics {
  const root = normalizeMqttTopicRoot(topicRoot);
  const id = validateDeviceId(deviceId);
  const base = `${root}/devices/${id}`;
  return {
    upLifecycle: `${base}/up/lifecycle`,
    upEvents: `${base}/up/events`,
    upCommandResults: `${base}/up/commands/results`,
    upArtifactsControl: `${base}/up/artifacts/control`,
    upRealtimeMedia: `${base}/up/realtime-media`,
    upArtifactChunk: (transferId, sequence) => {
      validateProtocolId(transferId, "artifact transfer ID");
      if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error("Artifact sequence is invalid");
      return `${base}/up/artifacts/chunks/${transferId}/${sequence}`;
    },
    downControl: `${base}/down/control`,
    downEventAcknowledgments: `${base}/down/events/acks`,
    downCommands: `${base}/down/commands`,
    downArtifactsControl: `${base}/down/artifacts/control`,
    downRealtimeMedia: `${base}/down/realtime-media`,
  };
}

export function buildGatewaySubscription(topicRoot: string, subscriptionGroup: string): string {
  const group = subscriptionGroup.trim().toLowerCase();
  if (!SHARED_SUBSCRIPTION_GROUP_PATTERN.test(group)) {
    throw new Error("MQTT shared-subscription group must be one lowercase ASCII segment without wildcards");
  }
  return `$share/${group}/${normalizeMqttTopicRoot(topicRoot)}/devices/+/up/#`;
}

export function parseDeviceIdFromMqttTopic(topicRoot: string, topic: string): string | undefined {
  const suffix = mqttDeviceTopicSuffix(topicRoot, topic);
  if (suffix?.[1] !== "up") return undefined;
  try {
    return validateDeviceId(suffix[0]);
  } catch {
    return undefined;
  }
}

export function parseArtifactChunkMqttTopic(
  topicRoot: string,
  topic: string,
): { deviceId: string; transferId: string; sequence: number } | undefined {
  const suffix = mqttDeviceTopicSuffix(topicRoot, topic);
  if (suffix?.length !== 6 || suffix[1] !== "up" || suffix[2] !== "artifacts" || suffix[3] !== "chunks") {
    return undefined;
  }
  try {
    const deviceId = validateDeviceId(suffix[0]);
    const transferId = validateProtocolId(suffix[4], "artifact transfer ID");
    const sequence = Number(suffix[5]);
    if (!Number.isSafeInteger(sequence) || sequence < 0) return undefined;
    return { deviceId, transferId, sequence };
  } catch {
    return undefined;
  }
}

export function validateProtocolId(value: string, label = "protocol ID"): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) {
    throw new Error(`${label} is invalid`);
  }
  return value;
}

function trimBoundarySlashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === "/") start += 1;
  while (end > start && value[end - 1] === "/") end -= 1;
  return value.slice(start, end);
}

function mqttDeviceTopicSuffix(topicRoot: string, topic: string): string[] | undefined {
  const rootSegments = normalizeMqttTopicRoot(topicRoot).split("/");
  const topicSegments = topic.split("/");
  if (topicSegments.length <= rootSegments.length + 3) return undefined;
  if (rootSegments.some((segment, index) => topicSegments[index] !== segment)) return undefined;
  if (topicSegments[rootSegments.length] !== "devices") return undefined;
  return topicSegments.slice(rootSegments.length + 1);
}
