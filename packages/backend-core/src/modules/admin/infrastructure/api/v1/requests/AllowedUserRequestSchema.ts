import { z } from "zod";

export const AllowedUserRequestSchema = z.object({
  email: z.string().email(),
});