import { z } from "zod";

export const UpdateUserRoleRequestSchema = z.object({
  role: z.string(),
});