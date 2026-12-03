import { z } from "zod";

export const CreateIdentityLinkTokenRequestSchema = z.object({
  provider: z.enum(["msentra", "apple", "google", "discord", "slack", "telegram"]),
  targetUserId: z.string().optional(),
  redirectUri: z.string().url().optional(),
  passkeyVerificationToken: z.string().min(1).optional(),
});

export type CreateIdentityLinkTokenRequest = z.infer<typeof CreateIdentityLinkTokenRequestSchema>;
