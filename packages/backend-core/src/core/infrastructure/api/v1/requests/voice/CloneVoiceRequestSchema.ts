import { z } from 'zod';

export const VOICE_CLONE_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const VOICE_CLONE_MAX_FILES = 3;
export const VOICE_CLONE_MAX_LABEL_CHARACTERS = 4096;
// Multipart bounds bytes before Zod validates characters, including multilingual labels.
export const VOICE_CLONE_MAX_FIELD_BYTES = VOICE_CLONE_MAX_LABEL_CHARACTERS * 4;

const labelsSchema = z
  .string()
  .max(VOICE_CLONE_MAX_LABEL_CHARACTERS)
  .refine((value) => {
    try {
      const parsed: unknown = JSON.parse(value);
      return z.record(z.string(), z.string().max(200)).safeParse(parsed).success;
    } catch {
      return false;
    }
  }, 'Labels must be a JSON object containing string values.');

export const CloneVoiceRequestSchema = z.object({
  description: z.string().max(1000),
  name: z.string().trim().min(1).max(100).optional(),
  labels: labelsSchema.optional(),
  provider: z.string().min(1).max(100).optional(),
  files: z
    .array(
      z.object({
        originalname: z.string().min(1).max(255),
        mimetype: z.string().regex(/^(audio\/|video\/webm$|application\/ogg$)/),
        size: z.number().int().positive().max(VOICE_CLONE_MAX_FILE_BYTES),
        buffer: z
          .instanceof(Buffer)
          .refine((value) => value.length > 0 && value.length <= VOICE_CLONE_MAX_FILE_BYTES),
      }),
    )
    .min(1)
    .max(VOICE_CLONE_MAX_FILES),
});

export type CloneVoiceRequest = z.infer<typeof CloneVoiceRequestSchema>;
