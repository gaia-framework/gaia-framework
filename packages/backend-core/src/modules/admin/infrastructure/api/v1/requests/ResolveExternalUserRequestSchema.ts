import { z } from "zod";

export const ResolveExternalUserRequestSchema = z.object({
  provider: z.string(),
  providerUserId: z.string(),
  username: z.string(),
});

export type ResolveExternalUserRequest = z.infer<typeof ResolveExternalUserRequestSchema>;