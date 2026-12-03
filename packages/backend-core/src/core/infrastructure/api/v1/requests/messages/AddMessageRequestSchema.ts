import { z } from "zod";
import { ContentItemSchema } from "./ContentItemSchema.js";

export const AddMessageRequestSchema = z.object({
  content: z.array(ContentItemSchema),
});
