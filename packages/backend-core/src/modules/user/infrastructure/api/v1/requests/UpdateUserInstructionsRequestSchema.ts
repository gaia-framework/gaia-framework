import { z } from 'zod';

export const UpdateUserInstructionsRequestSchema = z.object({
  instructions: z.string().nullable(),
}).strict();
