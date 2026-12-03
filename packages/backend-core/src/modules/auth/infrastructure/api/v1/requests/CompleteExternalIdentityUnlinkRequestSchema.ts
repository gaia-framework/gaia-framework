import { z } from "zod";

export const CompleteExternalIdentityUnlinkRequestSchema = z.object({
  unlinkToken: z.string().min(1),
  passkeyVerificationToken: z.string().min(1).optional(),
});

export type CompleteExternalIdentityUnlinkRequest = z.infer<typeof CompleteExternalIdentityUnlinkRequestSchema>;