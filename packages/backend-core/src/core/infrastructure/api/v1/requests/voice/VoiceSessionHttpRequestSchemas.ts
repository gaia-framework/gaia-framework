import { z } from 'zod';
import { deliveries, faces, gestures, moods, styles } from '../../../../../domain/models/voice/CompanionDirection.js';

function boundedUtf16Text(maximum: number) {
  return z.string().min(1).max(maximum)
    .refine(value => value.length <= maximum, `Must contain at most ${maximum} UTF-16 code units.`)
    .describe(`The server accepts 1–${maximum} UTF-16 code units without trimming. Supplementary Unicode characters count as two units. JSON Schema maxLength counts Unicode code points and is only an upper bound; the server also enforces the UTF-16 limit.`);
}

const identifier = boundedUtf16Text(128);
const answer = boundedUtf16Text(6000).regex(/\S/, 'An answer must not be blank.');

function labels<T extends string>(vocabulary: Record<T, string>) {
  return z.enum(Object.keys(vocabulary) as T[]);
}

const pose = z.strictObject({ gesture: labels(gestures), face: labels(faces) });
const style = labels(styles);
const cue = pose.extend({
  mood: labels(moods),
  delivery: labels(deliveries),
  style,
});

export const VoiceCompanionDirectionSchema = cue.extend({
  sequence: z.array(cue.extend({ phase: z.enum(['lead', 'bridge', 'settle']) })).min(1).max(3).optional(),
});

const caption = z.strictObject({
  speaker: z.enum(['user', 'assistant']),
  text: boundedUtf16Text(480).regex(/\S/),
});

export const CompanionDirectionContextSchema = z.strictObject({
  previous: cue.partial({ delivery: true, style: true }).optional(),
  recent: z.array(pose).max(4).optional(),
  style: style.optional(),
});

export const CompanionActivitySchema = z.enum(['working', 'researching', 'tool', 'approval', 'completed', 'failed', 'cancelled']);

export const VoiceCompanionRequestSchema = z.union([
  CompanionDirectionContextSchema.extend({
    lines: z.array(caption).min(1).max(4)
      .refine(lines => lines.some(line => line.speaker === 'user'))
      .meta({ override: { contains: { type: 'object', required: ['speaker'], properties: { speaker: { const: 'user' } } } } }),
    personalize: z.boolean().optional(),
  }),
  CompanionDirectionContextSchema.extend({
    activity: CompanionActivitySchema,
    lines: z.array(caption).max(0),
  }),
]);

export const VoiceSessionListRequestSchema = z.object({
  pendingOnly: z.enum(['true', 'false']).optional(),
  conversationId: identifier,
  before: identifier.optional(),
});

export const VoiceRequestCancelRequestSchema = z.object({
  commandId: identifier,
  // Preserve Number.isInteger admission, including integers beyond the safe-integer range.
  expectedRevision: z.number().min(1).refine(Number.isInteger).meta({ override: { type: 'integer' } }),
});

export const VoiceRequestClarificationRequestSchema = VoiceRequestCancelRequestSchema.extend({
  questionId: identifier,
  text: answer,
});

export const VoiceTaskClarificationRequestSchema = z.object({
  holdId: identifier,
  commandId: identifier,
  text: answer,
});
