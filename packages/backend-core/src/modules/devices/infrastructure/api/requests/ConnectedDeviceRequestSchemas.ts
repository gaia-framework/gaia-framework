import { z } from 'zod';
import { CONNECTED_DEVICE_RULE_MAX_HOURLY_ATTEMPT_LIMIT } from '../../../domain/entities/ConnectedDevice.js';

const MAX_CONNECTED_DEVICE_LIST_OFFSET = 10_000;

export const UpdateDeviceSchema = z.object({
  label: z.string().min(1).max(120).optional(),
  defaultAllowedRoots: z.array(z.string()).optional(),
  defaultWorkingDirectory: z.string().optional(),
  defaultPermissions: z
    .object({
      read: z.boolean().optional(),
      write: z.boolean().optional(),
      shell: z.boolean().optional(),
      gui: z.boolean().optional(),
    })
    .optional(),
});

export const ListAuditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(MAX_CONNECTED_DEVICE_LIST_OFFSET).default(0),
});

const HistoryTimeRangeFields = {
  from: z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value))
    .optional(),
  to: z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value))
    .optional(),
};

const isOrderedHistoryRange = (range: { from?: Date; to?: Date }) => !range.from || !range.to || range.from < range.to;

export const ListEventsQuerySchema = ListAuditQuerySchema.extend({
  deviceId: z.string().min(1).optional(),
  eventType: z.string().min(1).max(160).optional(),
  severity: z.enum(['info', 'warn', 'error']).optional(),
  hasMedia: z.coerce.boolean().optional(),
  ...HistoryTimeRangeFields,
}).refine(isOrderedHistoryRange, { message: 'from must be earlier than to', path: ['to'] });

const ListCommandsQueryObject = ListAuditQuerySchema.extend({
  deviceId: z.string().min(1).optional(),
  status: z.string().min(1).max(80).optional(),
  statusGroup: z.enum(['attention']).optional(),
  action: z.string().min(1).max(160).optional(),
  runtimeKind: z.enum(['local_agent', 'embedded_http']).optional(),
  ...HistoryTimeRangeFields,
});
export const ListCommandsQuerySchema = ListCommandsQueryObject.refine(isOrderedHistoryRange, {
  message: 'from must be earlier than to',
  path: ['to'],
});
export const ListDeviceCommandsQuerySchema = ListCommandsQueryObject.omit({ deviceId: true }).refine(
  isOrderedHistoryRange,
  { message: 'from must be earlier than to', path: ['to'] },
);

export const ListEventRulesQuerySchema = ListAuditQuerySchema.extend({
  deviceId: z.string().min(1).optional(),
  eventType: z.string().min(1).max(160).optional(),
  enabled: z.coerce.boolean().optional(),
});

export const ListEnrollmentsQuerySchema = ListAuditQuerySchema.extend({
  status: z.enum(['pending', 'consumed', 'expired', 'revoked']).optional(),
});

export const CreateEnrollmentSchema = z.object({
  label: z.string().min(1).max(120).optional(),
  deviceKind: z.string().min(1).max(80).optional(),
  deviceName: z.string().min(1).max(120).optional(),
  runtimeKind: z.enum(['local_agent', 'embedded_http']).optional(),
  transport: z.enum(['local_agent_websocket', 'mqtt', 'usb_serial_bridge', 'embedded_http']).optional(),
  expiresInMinutes: z.coerce.number().int().min(1).max(60).optional(),
});

export const RedeemEnrollmentSchema = z
  .object({
    code: z.string().min(4).max(64),
    deviceName: z.string().min(1).max(120).optional(),
    deviceKind: z.string().min(1).max(80).optional(),
    platform: z.string().min(1).max(80).optional(),
    client: z
      .object({
        kind: z.string().min(1).max(80).optional(),
        version: z.string().min(1).max(80).optional(),
      })
      .optional(),
    mqttCertificateProof: z
      .object({
        certificatePem: z.string().min(1).max(16_384),
        thumbprintSha256: z.string().regex(/^[0-9a-f]{64}$/i),
        signedAt: z.iso.datetime(),
        nonce: z.uuid(),
        signature: z.string().min(32).max(1024),
      })
      .strict()
      .optional(),
  })
  .strict();

export const RotateCredentialSchema = z
  .object({
    mqttCertificateProof: RedeemEnrollmentSchema.shape.mqttCertificateProof,
  })
  .strict();

export const ActivateMqttCredentialSchema = z
  .object({
    sessionId: z.uuid(),
  })
  .strict();

export const EventRuleConditionSchema = z.discriminatedUnion('operator', [
  z.object({ operator: z.literal('payload_equals'), path: z.string().min(1).max(200), value: z.unknown() }),
  z.object({ operator: z.literal('number_greater_than'), path: z.string().min(1).max(200), value: z.number() }),
  z.object({ operator: z.literal('number_less_than'), path: z.string().min(1).max(200), value: z.number() }),
  z.object({
    operator: z.literal('time_window'),
    timezone: z.string().min(1).max(80).optional(),
    start: z.string().regex(/^\d{2}:\d{2}$/),
    end: z.string().regex(/^\d{2}:\d{2}$/),
  }),
]);

export const EventRuleEffectBaseSchema = {
  id: z.string().min(1).max(80).optional(),
  enabled: z.boolean().optional(),
  required: z.boolean().optional(),
  delaySeconds: z.coerce.number().int().min(0).max(300).optional(),
  label: z.string().min(1).max(120).optional(),
};

export const EventRuleEffectSchema = z.discriminatedUnion('type', [
  z.object({
    ...EventRuleEffectBaseSchema,
    type: z.literal('notify'),
    delivery: z.enum(['notification_only', 'origin_conversation', 'dedicated_conversation']).optional(),
    title: z.string().min(1).max(160).optional(),
    message: z.string().min(1).max(4000).optional(),
  }),
  z.object({
    ...EventRuleEffectBaseSchema,
    type: z.literal('post_message'),
    delivery: z.enum(['origin_conversation', 'dedicated_conversation']).optional(),
    title: z.string().min(1).max(160).optional(),
    message: z.string().min(1).max(4000).optional(),
    notify: z.boolean().optional(),
    includeEventMedia: z.boolean().optional(),
  }),
  z.object({
    ...EventRuleEffectBaseSchema,
    type: z.literal('run_ai'),
    delivery: z.enum(['origin_conversation', 'dedicated_conversation']).optional(),
    title: z.string().min(1).max(160).optional(),
    message: z.string().min(1).max(4000).optional(),
    instructions: z.string().min(1).max(8000),
    notifyOnCompletion: z.boolean().optional(),
    includeEventMedia: z.boolean().optional(),
  }),
  z.object({
    ...EventRuleEffectBaseSchema,
    type: z.literal('invoke_device_action'),
    target: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('event_device') }),
        z.object({ kind: z.literal('device'), deviceId: z.string().min(1) }),
      ])
      .optional(),
    action: z.string().min(1).max(160),
    payload: z.unknown().optional(),
    requiredPermission: z.enum(['read', 'write', 'shell', 'gui']).optional(),
    timeoutMs: z.coerce.number().int().min(500).max(120000).optional(),
  }),
  z.object({
    ...EventRuleEffectBaseSchema,
    type: z.literal('realtime_media'),
    target: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('event_device') }),
        z.object({ kind: z.literal('device'), deviceId: z.string().min(1) }),
      ])
      .optional(),
    operation: z.enum(['start_stream', 'start_recording', 'analyze_stream']),
    sourceId: z.string().min(1).max(80),
    profileId: z.string().min(1).max(80),
    maximumSeconds: z.coerce.number().int().min(30).max(1800).optional(),
    prompt: z.string().min(1).max(8000).optional(),
    frameCount: z.coerce.number().int().min(1).max(5).optional(),
    retainEvidence: z.boolean().optional(),
  }),
]);

export const CreateEventRuleSchema = z.object({
  name: z.string().min(1).max(160).optional(),
  enabled: z.boolean().optional(),
  deviceId: z.string().min(1).nullable().optional(),
  eventType: z.string().min(1).max(160),
  condition: EventRuleConditionSchema.nullable().optional(),
  cooldownSeconds: z.coerce.number().int().min(0).max(86400).optional(),
  failureBackoffSeconds: z.coerce.number().int().min(0).max(86400).optional(),
  hourlyAttemptLimit: z.coerce.number().int().min(1).max(CONNECTED_DEVICE_RULE_MAX_HOURLY_ATTEMPT_LIMIT).optional(),
  effects: z.array(EventRuleEffectSchema).min(1).max(10).optional(),
  originConversationId: z.string().min(1).nullable().optional(),
});

export const UpdateEventRuleSchema = CreateEventRuleSchema.partial();

export const EmbeddedDescriptorSchema = z.record(z.string(), z.unknown());

export const ConnectedDeviceComponentSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.string().min(1).max(80),
  label: z.string().min(1).max(120).optional(),
  role: z.string().min(1).max(80).optional(),
  connection: z.string().min(1).max(80).optional(),
  status: z.enum(['online', 'degraded', 'offline', 'unknown']).default('unknown'),
  lastSeenAt: z.string().min(1).max(80).optional(),
  details: z.record(z.string(), z.union([z.string().max(240), z.number(), z.boolean(), z.null()])).optional(),
});

export const EmbeddedSessionSchema = z.object({
  firmwareVersion: z.string().min(1).max(80).optional(),
  bootId: z.string().min(1).max(120).optional(),
  device: z
    .object({
      deviceName: z.string().min(1).max(120).optional(),
      deviceKind: z.string().min(1).max(80).optional(),
      platform: z.string().min(1).max(80).optional(),
      client: z
        .object({
          kind: z.string().min(1).max(80).optional(),
          version: z.string().min(1).max(80).optional(),
        })
        .optional(),
    })
    .optional(),
  supportedActions: z.array(z.string().min(1).max(160)).max(50).optional(),
  actionDescriptors: z.array(EmbeddedDescriptorSchema).max(50).optional(),
  supportedEvents: z.array(z.string().min(1).max(160)).max(50).optional(),
  eventDescriptors: z.array(EmbeddedDescriptorSchema).max(50).optional(),
  components: z.array(ConnectedDeviceComponentSchema).max(20).optional(),
});

export const EmbeddedCheckInSchema = z.object({
  sessionId: z.string().min(1).max(160),
  results: z
    .array(
      z.object({
        commandId: z.string().min(1).max(120),
        success: z.boolean(),
        payload: z.unknown().optional(),
        error: z.string().max(500).optional(),
      }),
    )
    .max(10)
    .optional(),
  events: z
    .array(
      z
        .object({
          event: z.string().min(1).max(160),
          payload: z.unknown().optional(),
          severity: z.enum(['info', 'warn', 'error']).optional(),
          occurredAt: z.string().max(80).optional(),
          sourceEventId: z.uuid().optional(),
          streamKey: z.string().min(1).max(160).optional(),
          deliveryMode: z.enum(['best_effort', 'latest_state', 'durable_event']).optional(),
        })
        .strict(),
    )
    .max(10)
    .optional(),
});
