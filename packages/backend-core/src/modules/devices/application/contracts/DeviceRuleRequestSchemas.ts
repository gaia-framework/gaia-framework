import { z } from 'zod';
import { CONNECTED_DEVICE_RULE_MAX_HOURLY_ATTEMPT_LIMIT } from '../../domain/entities/ConnectedDevice.js';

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
