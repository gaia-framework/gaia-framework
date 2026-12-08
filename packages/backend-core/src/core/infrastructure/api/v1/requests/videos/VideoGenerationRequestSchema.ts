import { z } from 'zod';
import { VIDU_MAX_DURATION } from '../../../../../domain/models/videos/VideoGenerationRequest.js';

export const VideoGenerationRequestSchema = z
  .object({
    prompt: z.string().trim().min(1).max(32_000),
    model: z.string().optional(),
    duration: z.int().min(1).max(VIDU_MAX_DURATION).optional(),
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
