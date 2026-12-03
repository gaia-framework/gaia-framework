import { z } from 'zod';

export const KnowledgeConfigSchema = z
  .object({
    extraction: z
      .object({
        provider: z.enum(['local', 'azure']).default('local'),
        azure: z
          .object({
            endpoint: z
              .url()
              .refine((value) => new URL(value).protocol === 'https:', 'Azure endpoint must use HTTPS'),
            apiKey: z.string().min(1).optional(),
          })
          .optional(),
      })
      .prefault({}),
  })
  .prefault({})
  .superRefine((value, context) => {
    if (value.extraction.provider === 'azure' && !value.extraction.azure) {
      context.addIssue({
        code: 'custom',
        path: ['extraction', 'azure'],
        message: 'Azure document extraction requires an endpoint.',
      });
    }
  });
