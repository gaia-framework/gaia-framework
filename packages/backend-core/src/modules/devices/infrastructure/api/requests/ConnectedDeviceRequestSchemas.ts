import { z } from 'zod';
export { CreateEventRuleSchema, UpdateEventRuleSchema, EventRuleEffectSchema, EventRuleEffectBaseSchema, EventRuleConditionSchema } from '../../../application/contracts/DeviceRuleRequestSchemas.js';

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

// Preserve legacy truthiness for other query values while honoring the SDK's literal "false".
const DeviceBooleanQuery = z.preprocess((value) => value === 'false' ? false : value, z.coerce.boolean());

export const ListEventsQuerySchema = ListAuditQuerySchema.extend({
  deviceId: z.string().min(1).optional(),
  eventType: z.string().min(1).max(160).optional(),
  severity: z.enum(['info', 'warn', 'error']).optional(),
  // An empty media filter historically returned the full history.
  hasMedia: z.preprocess((value) => value === '' ? undefined : value, DeviceBooleanQuery.optional()),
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
  enabled: DeviceBooleanQuery.optional(),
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
