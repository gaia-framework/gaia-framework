import { z } from 'zod';
import {
  EventRuleConditionSchema,
  EventRuleEffectSchema,
  ConnectedDeviceComponentSchema,
} from '../requests/ConnectedDeviceRequestSchemas.js';

export const deviceTimestamp = z.iso.datetime({ offset: true });
const nullableTime = deviceTimestamp.nullable().optional();
const optionalText = z.string().optional();
const nullableText = z.string().nullable().optional();
export const deviceJsonObject = z.record(z.string(), z.json());
export const deviceRuntimeKind = z.enum(['local_agent', 'embedded_http']);
export const deviceTransport = z.enum(['local_agent_websocket', 'mqtt', 'usb_serial_bridge', 'embedded_http']);
export const devicePermissions = z.object({
  read: z.boolean(),
  write: z.boolean(),
  shell: z.boolean(),
  gui: z.boolean(),
});
const actionParameterValue = z.union([z.string(), z.number(), z.boolean()]);
const actionParameter = z.object({
  name: z.string(),
  label: z.string(),
  type: z.enum(['string', 'number', 'integer', 'boolean', 'enum']),
  required: z.boolean().optional(),
  description: optionalText,
  defaultValue: actionParameterValue.optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  unit: optionalText,
  options: z.array(z.object({ label: z.string(), value: actionParameterValue })).optional(),
  advanced: z.boolean().optional(),
});
const actionDescriptor = z.object({
  action: z.string(),
  capability: z.string(),
  capabilityLabel: z.string(),
  label: z.string(),
  kind: z.enum(['sensor', 'actuator']),
  parameters: z.array(actionParameter).optional(),
}).meta({ id: 'ConnectedDeviceActionDescriptor' });
const eventDescriptor = z.object({
  event: z.string(),
  capability: z.string(),
  capabilityLabel: z.string(),
  label: z.string(),
  delivery: z
    .object({ mode: z.enum(['best_effort', 'latest_state', 'durable_event']), maximumAgeMs: z.number().optional() })
    .optional(),
});
const realtimeMediaSource = z.object({
  sourceId: z.string(),
  label: optionalText,
  kinds: z.array(z.enum(['video', 'audio'])),
  publisherModes: z.array(z.literal('whip')),
  interactive: z.boolean().optional(),
  profiles: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(['video', 'audio']),
      codec: z.enum(['h264', 'opus']),
      width: z.number().optional(),
      height: z.number().optional(),
      framesPerSecond: z.number().optional(),
      bitrateBps: z.number().optional(),
      sampleRate: z.number().optional(),
      channels: z.number().optional(),
    }),
  ),
}).meta({ id: 'ConnectedDeviceRealtimeMediaSource' });
const deviceHealth = z.object({
  status: z.enum(['online', 'offline', 'revoked']),
  lastSeenAt: deviceTimestamp.optional(),
  lastHeartbeatAt: deviceTimestamp.optional(),
  lastEventAt: deviceTimestamp.optional(),
  lastIssue: z
    .object({
      eventType: z.string(),
      severity: z.enum(['info', 'warn', 'error']),
      occurredAt: deviceTimestamp,
      receivedAt: deviceTimestamp,
    })
    .optional(),
  activeConnectionCount: z.number(),
  recentReconnectCount: z.number(),
  artifactPendingCount: z.number(),
  artifactPendingBytes: z.number(),
  artifactOldestPendingAgeMs: z.number().optional(),
});
const descriptors = {
  components: z.array(ConnectedDeviceComponentSchema).optional(),
  supportedActions: z.array(z.string()).optional(),
  actionDescriptors: z.array(actionDescriptor).optional(),
  actionAvailability: z
    .array(
      z.object({
        action: z.string(),
        status: z.enum(['available', 'unavailable', 'degraded']),
        componentId: optionalText,
        reason: optionalText,
        updatedAt: z.string(),
      }),
    )
    .optional(),
  supportedEvents: z.array(z.string()).optional(),
  eventDescriptors: z.array(eventDescriptor).optional(),
  realtimeMediaSources: z.array(realtimeMediaSource).optional(),
  capabilitySnapshotVersion: z.number().optional(),
  capabilitySnapshotCorrelationId: nullableText,
  capabilitySnapshotAcceptedAt: nullableTime,
};
export const deviceConnection = z
  .object({
    id: z.string(),
    deviceId: nullableText,
    sessionId: z.string(),
    ownerGeneration: z.number().optional(),
    runtimeKind: deviceRuntimeKind,
    transport: deviceTransport,
    status: z.enum(['pending', 'connecting', 'connected', 'disconnected', 'expired', 'revoked']),
    label: nullableText,
    conversationId: nullableText,
    connectedAt: deviceTimestamp.optional(),
    disconnectedAt: deviceTimestamp.optional(),
    expiresAt: deviceTimestamp.optional(),
    lastHeartbeatAt: deviceTimestamp.optional(),
    allowedRoots: z.array(z.string()),
    workingDirectory: nullableText,
    permissions: devicePermissions,
    metadata: deviceJsonObject.optional(),
    ...descriptors,
    createdAt: deviceTimestamp,
    updatedAt: deviceTimestamp,
  })
  .meta({ id: 'ConnectedDeviceConnection' });
export const connectedDevice = z
  .object({
    id: z.string(),
    label: nullableText,
    deviceName: nullableText,
    deviceKind: nullableText,
    platform: nullableText,
    runtimeKind: deviceRuntimeKind,
    ownerGeneration: z.number().optional(),
    identityMode: z.enum(['standalone', 'bridged', 'subdevice']).optional(),
    transport: deviceTransport.optional(),
    physicalLink: nullableText,
    parentDeviceId: nullableText,
    gatewayDeviceId: nullableText,
    clientKind: nullableText,
    clientVersion: nullableText,
    status: z.enum(['online', 'offline', 'revoked']),
    trusted: z.boolean(),
    ...descriptors,
    capabilitySnapshotConnectionId: nullableText,
    revokedAt: nullableTime,
    defaultAllowedRoots: z.array(z.string()).optional(),
    defaultWorkingDirectory: nullableText,
    defaultPermissions: devicePermissions,
    firstSeenAt: deviceTimestamp,
    lastSeenAt: deviceTimestamp.optional(),
    createdAt: deviceTimestamp,
    updatedAt: deviceTimestamp,
    mqttProvider: z.enum(['generic', 'azure_event_grid']).optional(),
    latestConnection: deviceConnection.optional(),
    health: deviceHealth.optional(),
  })
  .meta({ id: 'ConnectedDevice' });
export const deviceEnrollment = z
  .object({
    id: z.string(),
    status: z.enum(['pending', 'consumed', 'expired', 'revoked']),
    requestedLabel: nullableText,
    requestedDeviceName: nullableText,
    requestedDeviceKind: nullableText,
    runtimeKind: deviceRuntimeKind,
    requestedTransport: deviceTransport,
    expiresAt: deviceTimestamp,
    consumedAt: nullableTime,
    revokedAt: nullableTime,
    deviceId: nullableText,
    credentialId: nullableText,
    createdAt: deviceTimestamp,
    updatedAt: deviceTimestamp,
  })
  .meta({ id: 'ConnectedDeviceEnrollment' });
export const deviceCredential = z.object({
  id: z.string(),
  deviceId: z.string(),
  method: z.literal('device_key'),
  keyPrefix: z.string(),
  scopes: z.array(z.string()),
  expiresAt: nullableTime,
  rotatedAt: nullableTime,
  createdAt: deviceTimestamp,
}).meta({ id: 'ConnectedDeviceCredential' });
const mqttBase = z.object({
  brokerUrl: z.string(),
  clientId: z.string(),
  topicRoot: z.string(),
  protocolVersion: z.literal(5),
  caCertificate: optionalText,
});
const mqttCredential = z.union([
  mqttBase.extend({
    provider: z.literal('mosquitto').optional(),
    username: z.string(),
    password: z.string(),
    authentication: z.object({ type: z.literal('username_password') }).optional(),
  }),
  mqttBase.extend({
    provider: z.literal('azure_event_grid'),
    authentication: z.object({
      type: z.literal('x509_thumbprint'),
      authenticationName: z.string(),
      thumbprintSha256: z.string(),
      expiresAt: z.string(),
      provisionedAt: z.string(),
    }),
  }),
]).meta({ id: 'ConnectedDeviceMqttCredential' });
export const credentialRotation = z.object({
  credential: deviceCredential,
  deviceId: z.string(),
  keyPrefix: z.string(),
  deviceKey: z.string(),
  mqtt: mqttCredential
    .optional()
    .describe(
      'Public broker provisioning details. Contains connection credentials; excludes brokerCredentialId and brokerResourceId.',
    ),
}).meta({ id: 'ConnectedDeviceCredentialRotation' });
export const deviceEvent = z
  .object({
    id: z.string(),
    deviceId: z.string(),
    connectionId: nullableText,
    sessionId: z.string(),
    eventType: z.string(),
    sourceEventId: nullableText,
    streamKey: nullableText,
    deliveryMode: z.enum(['best_effort', 'latest_state', 'durable_event']).nullable().optional(),
    expiresAt: deviceTimestamp.optional(),
    ingressTransport: deviceTransport,
    payload: z.json().optional(),
    severity: z.enum(['info', 'warn', 'error']),
    occurredAt: deviceTimestamp,
    receivedAt: deviceTimestamp,
  })
  .meta({ id: 'ConnectedDeviceEvent' });
export const deviceCommandHistory = z.object({
  id: z.string(),
  kind: z.enum(['action_audit', 'device_command']),
  deviceId: optionalText,
  deviceLabel: optionalText,
  action: z.string(),
  status: z.string(),
  runtimeKind: deviceRuntimeKind.optional(),
  transport: deviceTransport.optional(),
  outcomeCertainty: z.enum(['known', 'outcome_unknown']).optional(),
  createdAt: deviceTimestamp,
  deliveredAt: nullableTime,
  completedAt: nullableTime,
  expiresAt: nullableTime,
  attemptCount: z.number().optional(),
  errorSummary: optionalText,
  resultSummary: optionalText,
  actionAuditId: optionalText,
  commandId: optionalText,
}).meta({ id: 'ConnectedDeviceCommandHistory' });
export const deviceAudit = z.object({
  id: z.string(),
  deviceId: optionalText,
  connectionId: nullableText,
  sessionId: nullableText,
  runtimeKind: deviceRuntimeKind,
  action: z.string(),
  permissionCategory: z.enum(['read', 'write', 'shell', 'gui']),
  status: z.enum(['success', 'error', 'blocked', 'timeout']),
  requestedAt: deviceTimestamp,
  completedAt: deviceTimestamp.optional(),
  targetSummary: nullableText,
  error: nullableText,
});
export const deviceRule = z
  .object({
    id: z.string(),
    name: z.string(),
    enabled: z.boolean(),
    deviceId: nullableText,
    eventType: z.string(),
    condition: EventRuleConditionSchema.nullable().optional(),
    cooldownSeconds: z.number(),
    failureBackoffSeconds: z.number(),
    hourlyAttemptLimit: z.number(),
    effects: z.array(EventRuleEffectSchema),
    originConversationId: nullableText,
    targetConversationId: nullableText,
    lastAttemptedAt: nullableTime,
    lastTriggeredAt: nullableTime,
    lastErrorAt: nullableTime,
    lastMatchedEventId: nullableText,
    attemptCount: z.number(),
    triggerCount: z.number(),
    lastError: nullableText,
    createdAt: deviceTimestamp,
    updatedAt: deviceTimestamp,
  })
  .meta({ id: 'ConnectedDeviceEventRule' });
export const deviceRuntime = z.object({
  name: z.string(),
  displayName: z.string(),
  runtimeKind: deviceRuntimeKind.optional(),
  identityMode: z.enum(['standalone', 'bridged', 'subdevice']).optional(),
  transport: deviceTransport.optional(),
  supportedTransports: z.array(deviceTransport).optional(),
  physicalLink: nullableText,
  gatewayDeviceId: nullableText,
  description: optionalText,
  defaultDeviceKind: optionalText,
  defaultLabel: optionalText,
  exampleDeviceName: optionalText,
  mqttProvider: z.enum(['generic', 'azure_event_grid']).optional(),
});
