import { z } from "zod";

export const LookupExternalUserRequestSchema = z.object({
  provider: z.string(),
  providerUserId: z.string(),
});

export type LookupExternalUserRequest = z.infer<typeof LookupExternalUserRequestSchema>;