import { z } from 'zod';
import { CreateEventRuleSchema } from '../../devices/application/contracts/DeviceRuleRequestSchemas.js';
import { WatcherDefinitionError } from '../domain/WatcherDefinitionError.js';

const toolObservation = z.strictObject({
  kind: z.literal('tool'),
  function: z.string().min(1).max(256).describe('Exact function selected from tools available in the current context.'),
  arguments: z.record(z.string(), z.unknown()).describe('Arguments for this resource, using the selected function schema.'),
});

const deviceEvent = z.strictObject({
  kind: z.literal('device_event'),
  deviceId: z.string().min(1).max(160),
  eventType: z.string().min(1).max(160),
  streamKey: z.string().min(1).max(160).optional(),
});

const deviceRule = CreateEventRuleSchema.omit({
  name: true, enabled: true, originConversationId: true,
}).extend({
  kind: z.literal('device_rule'),
  deviceId: z.string().min(1).max(160),
  effects: CreateEventRuleSchema.shape.effects.unwrap(),
}).strict();

export const ManagedSourceSchema = z.discriminatedUnion('kind', [
  toolObservation.extend({ toolId: z.string().optional() }),
  deviceEvent,
  deviceRule.extend({ deviceId: z.string().nullable().optional() }),
]);

export const WatcherInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(160).optional(),
  observe: z.discriminatedUnion('kind', [toolObservation, deviceEvent, deviceRule]),
  schedule: z.union([
    z.strictObject({ intervalSeconds: z.number().int().min(1).max(31_536_000) }),
    z.strictObject({
      recurrenceRule: z.string().min(1).max(160).describe('Six-field cron expression including seconds, such as 0 0 8 * * * for daily at 08:00.'),
      timezone: z.string().min(1).max(100).describe('IANA time zone for the cron expression, such as America/New_York.'),
    }),
  ]).optional(),
  instruction: z.string().trim().min(1).max(4000),
  repeat: z.enum(['once', 'ongoing']).optional(),
  cooldownSeconds: z.number().int().min(0).max(86400).optional(),
  matchBehavior: z.enum(['condition', 'transition', 'new_match']).optional(),
  firstCheck: z.enum(['evaluate', 'baseline']).optional(),
  comparison: z.strictObject({
    field: z.string().min(1).max(160).describe('Dotted path verified in an actual source result, such as temperature or payload.temperature.'),
    operator: z.enum(['below', 'above', 'equals']),
    value: z.union([z.number(), z.string(), z.boolean()]),
    unit: z.string().min(1).max(32).optional().describe('Use only if the source returns a sibling unit field. Omit for a unitless count such as quantity.'),
  }).optional().describe('Use only when the observed result shape is known and a single comparison fully decides the match. Otherwise omit this field and let the model evaluate the evidence.'),
  onMatch: z.enum(['notify', 'run']).optional(),
  model: z.string().min(1).max(256).optional().describe('Omit to inherit the conversation model. Set only when the user requests a model override, using its exact available GAIA model ID including provider.'),
  lookupTools: z.array(z.string().min(1).max(128)).max(24).optional()
    .describe('Available functions needed to gather additional context during an evaluation.'),
  actionTools: z.array(z.string().min(1).max(128)).max(24).optional()
    .describe('Available functions the user requested for a follow-up Run after a match.'),
});

export const WatcherUpdateSchema = WatcherInputSchema.partial().extend({
  schedule: WatcherInputSchema.shape.schedule.nullable(),
  comparison: WatcherInputSchema.shape.comparison.nullable(),
}).refine(
  changes => Object.keys(changes).length > 0,
  'Specify at least one change.',
);

export const CreateWatcherHttpSchema = WatcherInputSchema.extend({
  conversationId: z.string().min(1).max(256).optional(),
});

export function parseWatcherRequest<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    throw new WatcherDefinitionError(400, 'Invalid watcher request', {
      code: 'invalid_watcher_request',
      details: result.error.issues.map(issue => ({ path: issue.path, message: issue.message })),
    });
  }

  return result.data;
}
