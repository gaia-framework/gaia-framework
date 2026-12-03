import { z } from "zod";

export const UserRegistrationRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().optional(),
  provider: z.string().optional(),
});