import { z } from 'zod';

function boundedUtf16Text(maximum: number) {
  return z.string().min(1).max(maximum)
    .refine(value => value.length <= maximum, `Must contain at most ${maximum} UTF-16 code units.`)
    .describe(`The server accepts 1–${maximum} UTF-16 code units without trimming. Supplementary Unicode characters count as two units. JSON Schema maxLength counts Unicode code points and is only an upper bound; the server also enforces the UTF-16 limit.`);
}

const identifier = boundedUtf16Text(128);
const answer = boundedUtf16Text(6000).regex(/\S/, 'An answer must not be blank.');

export const VoiceSessionListRequestSchema = z.object({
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
