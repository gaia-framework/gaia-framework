import { z } from "zod";

export const ToolReferenceSchema = z.object({
  name: z.string().refine(name => name.trim().length > 0, { message: 'Tool name must not be blank' }),
});
