import { z } from 'zod';

export const InteractiveStateParams = z.object({
  conversationId: z.string().min(1).max(255).regex(/^[A-Za-z0-9_.: -]+$/),
  messageId: z.guid(),
  invocationId: z.string().min(1).max(255).regex(/^[A-Za-z0-9_.:-]+$/),
});

export const InteractiveStateSchema = z.strictObject({
  revision: z.number().int().min(0).max(2_147_483_647),
  values: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/), z.string().min(1).max(32))
    .refine(values => Object.keys(values).length <= 48)
    .meta({ maxProperties: 48 }),
});

export const InteractiveStateUpdateSchema = InteractiveStateSchema.extend({
  revision: z.number().int().min(0).max(2_147_483_646),
});
