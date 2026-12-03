import { z } from 'zod';

export const GooglePurposeSchema = z.enum(['login', 'identity_link', 'self_service_verification']);
export const GoogleChallengeRequestSchema = z
  .object({
    purpose: GooglePurposeSchema,
    authorizationToken: z.string().min(1).max(4096).optional(),
  })
  .strict();
export const GoogleCompleteRequestSchema = z
  .object({
    purpose: GooglePurposeSchema,
    challengeToken: z.string().min(32).max(256),
    nonce: z.string().min(32).max(256),
    credential: z.string().min(1).max(16_384),
    authorizationToken: z.string().min(1).max(4096).optional(),
  })
  .strict();
export const GoogleNativeLinkRequestSchema = z
  .object({
    linkToken: z.string().min(32).max(256),
    credential: z.string().min(1).max(16_384),
  })
  .strict();
export const GoogleHostedLinkRequestSchema = z
  .object({
    linkToken: z.string().min(32).max(256),
    nonce: z.string().min(32).max(256),
    credential: z.string().min(1).max(16_384),
  })
  .strict();
export const GoogleRedirectRequestSchema = z
  .object({
    credential: z.string().min(1).max(16_384),
    g_csrf_token: z.string().min(16).max(512),
    state: z.string().min(65).max(513),
    select_by: z.string().max(64).optional(),
  })
  .loose();
