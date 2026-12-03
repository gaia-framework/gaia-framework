import { z } from 'zod';

export const CreateSessionSchema = z
  .object({
    deviceId: z.uuid(),
    sourceId: z.string().min(1).max(80),
    profileId: z.string().min(1).max(80),
    idempotencyKey: z.string().min(8).max(160),
    maximumSeconds: z.coerce.number().int().min(30).max(86_400).optional(),
  })
  .strict();
export const AnalysisSchema = z
  .object({
    prompt: z.string().min(1).max(8_000),
    frameCount: z.coerce.number().int().min(1).max(5).optional(),
    retainEvidence: z.boolean().optional(),
  })
  .strict();
export const RecordingSchema = z
  .object({ durationSeconds: z.coerce.number().int().min(5).max(86_400).optional() })
  .strict();
export const LimitSchema = z.coerce.number().int().min(1).max(100);
