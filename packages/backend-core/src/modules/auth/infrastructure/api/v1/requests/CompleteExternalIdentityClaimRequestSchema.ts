import { z } from "zod";

export const CompleteExternalIdentityClaimRequestSchema = z.object({
  claimToken: z.string().min(1),
});

export type CompleteExternalIdentityClaimRequest = z.infer<typeof CompleteExternalIdentityClaimRequestSchema>;