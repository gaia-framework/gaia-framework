import { z } from "zod";

export const AppleSignInRequestSchema = z.object({
  idToken: z.string(),
});