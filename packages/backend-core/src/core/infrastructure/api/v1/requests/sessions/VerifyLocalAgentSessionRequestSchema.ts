import { z } from "zod";

export const VerifyLocalAgentSessionRequestSchema = z.object({
  sessionId: z.string(),
});

export const CreateLocalAgentSessionRequestSchema = z.object({
  label: z.string().trim().min(1).max(120).optional(),
  conversationId: z.string().trim().min(1).optional(),
  expiresInMinutes: z.number().int().positive().max(1440).optional(),
});
