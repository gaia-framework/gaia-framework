import { z } from 'zod';

export const RunInspectionIdSchema = z.guid();

export const FeedbackSchema = z.strictObject({
  rating: z.enum(['positive', 'negative']),
  reason: z.enum(['incorrect', 'wrong_tool', 'incomplete', 'slow', 'instructions', 'other'])
    .optional().describe('Allowed only for a negative rating.'),
}).refine(value => value.rating === 'negative' || !value.reason).meta({
  not: { required: ['reason'], properties: { rating: { enum: ['positive'] }, reason: { type: 'string' } } },
});

export const ExperienceSchema = z.strictObject({
  platform: z.enum(['android', 'ios', 'windows', 'web']),
  samples: z.array(z.strictObject({
    stage: z.enum(['first_text', 'first_activity', 'approval_visible', 'approval_resume', 'caught_up', 'final_render', 'voice_playback']),
    durationMs: z.number().int().min(0).max(3_600_000),
  })).min(1).max(24),
});
