import { z } from "zod";

export const customServerFields = z.object({
  label: z.string().trim().min(1).max(60),
  url: z.string().check(z.url()).max(2048).describe("At most 2048 characters including URL percent-encoding."),
  tools: z.array(z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/)).min(1).max(32),
}).strict();
export const customMcpInput = customServerFields.extend({
  token: z.string().regex(/^[!-~]{1,8192}$/).optional(),
});
export type CustomMcpInput = z.infer<typeof customMcpInput>;
export type CustomMcpSummary = z.infer<typeof customServerFields> & { id: string };
