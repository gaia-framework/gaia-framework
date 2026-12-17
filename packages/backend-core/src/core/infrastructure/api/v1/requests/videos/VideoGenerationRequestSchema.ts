import { z } from 'zod';

export const VideoGenerationRequestSchema = z
  .object({
    prompt: z.string().trim().min(1).max(32_000),
    model: z.string().optional(),
    operation: z.enum(['generate', 'edit', 'extend']).optional(),
    audio: z.boolean().optional(),
    audioReferenceMode: z.enum(['reference', 'voice', 'soundtrack']).optional(),
    renderMode: z.enum(['fast', 'quality']).optional(),
    duration: z.union([z.literal(-1), z.number().int().min(1).max(45)]).optional(),
    aspectRatio: z.enum(['adaptive', '16:9', '9:16', '21:9', '1:1', '4:3', '3:4', '2:1', '9:21']).optional(),
    resolution: z.enum(['360p', '480p', '720p', '1080p', '1440p', '4k']).optional(),
    references: z
      .array(
        z
          .object({
            mediaId: z.string().trim().min(1).max(200),
            role: z.enum(['reference', 'firstFrame', 'lastFrame']),
          })
          .strict(),
      )
      .max(70)
      .optional(),
  })
  .strict();
