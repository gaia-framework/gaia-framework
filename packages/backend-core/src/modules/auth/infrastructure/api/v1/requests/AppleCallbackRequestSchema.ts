import { z } from "zod";

export const AppleCallbackRequestSchema = z.object({
  code: z.string().min(1).max(8_192).optional(),
  continueLink: z.enum(['1', 'auto']).optional(),
  state: z.string().min(1).max(16_384).optional(),
  user: z.string().max(16_384).optional(),
  error: z.string().max(200).optional(),
}).refine(value => Boolean(value.code || value.error), { message: 'Missing Apple authorization response' });
