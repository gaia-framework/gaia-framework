import { z } from "zod";

export const CompleteMsEntraLinkRequestSchema = z.object({
  linkToken: z.string().min(1),
});

export type CompleteMsEntraLinkRequest = z.infer<typeof CompleteMsEntraLinkRequestSchema>;