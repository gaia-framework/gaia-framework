import { z } from 'zod';

export const RunInspectionIdSchema = z.guid();

export const FeedbackSchema = z.strictObject({
  rating: z.enum(['positive', 'negative']),
  reason: z.enum(['incorrect', 'wrong_tool', 'incomplete', 'slow', 'instructions', 'other'])
    .optional().describe('Allowed only for a negative rating.'),
}).refine(value => value.rating === 'negative' || !value.reason).meta({
  not: { required: ['reason'], properties: { rating: { enum: ['positive'] }, reason: { type: 'string' } } },
});

export const ConversationInspectionId = z.string().min(1).max(255);
export const ConversationInspectionQuery = z.strictObject({ before: RunInspectionIdSchema.optional() });

const stage = z.enum([
  'first_text', 'first_activity', 'approval_visible', 'approval_resume', 'caught_up', 'final_render', 'voice_playback',
]);

export const ExperienceSchema = z.strictObject({
  platform: z.enum(['android', 'ios', 'windows', 'web']),
  samples: z.array(z.strictObject({
    stage,
    durationMs: z.number().int().min(0).max(3_600_000),
  })).max(24),
  coverage: z.array(z.strictObject({
    stage,
    outcome: z.enum(['started', 'discarded', 'dropped']),
    count: z.number().int().min(1).max(1_000_000),
  })).max(21).optional().describe('At most one count per stage and outcome in the batch.'),
}).refine(({ samples, coverage }) => {
  if (!coverage?.length) return samples.length > 0;

  return new Set(coverage.map(item => item.stage + ':' + item.outcome)).size === coverage.length;
}).meta({ anyOf: [
  { required: ['coverage'], properties: { coverage: { type: 'array', minItems: 1 } } },
  { properties: { samples: { type: 'array', minItems: 1 } } },
] });
