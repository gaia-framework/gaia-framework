import { z } from "zod";

export const CreateExternalIdentityClaimTokenRequestSchema = z.object({
  provider: z.string().min(1),
  providerUserId: z.string().min(1),
  providerUsername: z.string().min(1).optional(),
  redirectUri: z.string().url().optional(),
});

export type CreateExternalIdentityClaimTokenRequest = z.infer<typeof CreateExternalIdentityClaimTokenRequestSchema>;