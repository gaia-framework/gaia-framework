import { z } from "zod";

export const CreateUserRequestSchema = z.object({
  email: z.string().email().optional(),
  role: z.string(),
  provider: z.string(),
  name: z.string(),
  type: z.enum(['user', 'service']),
  servicePurpose: z.literal('general').optional(),
}).superRefine((value, context) => {
  if (value.type === 'user' && value.servicePurpose) {
    context.addIssue({ code: 'custom', path: ['servicePurpose'], message: 'Only service users may have a service purpose' });
  }
});
