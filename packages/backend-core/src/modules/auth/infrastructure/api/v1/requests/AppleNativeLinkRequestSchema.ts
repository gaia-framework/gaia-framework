import { z } from 'zod';

export const AppleNativeLinkRequestSchema = z
  .object({
    linkToken: z.string().min(32).max(256),
    idToken: z.string().min(1).max(16_384),
    nonce: z.string().min(32).max(256),
    name: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
