import { z } from 'zod';

export const VideoGenerationRequestSchema = z
  .object({
    prompt: z.string().trim().min(1).max(32_000),
    model: z.string().optional(),
    aspectRatio: z.enum(['16:9', '9:16']).optional(),
    resolution: z.enum(['360p', '720p', '1080p', '4k']).optional(),
    references: z
      .array(
        z
          .object({
            mediaId: z.string().trim().min(1).max(200),
            role: z.enum(['reference', 'firstFrame', 'lastFrame']),
          })
          .strict(),
      )
      .max(4)
      .optional(),
  })
  .strict();
