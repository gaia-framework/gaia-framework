import { z } from "zod";

export const AddEmailSignInMethodRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

export type AddEmailSignInMethodRequest = z.infer<typeof AddEmailSignInMethodRequestSchema>;