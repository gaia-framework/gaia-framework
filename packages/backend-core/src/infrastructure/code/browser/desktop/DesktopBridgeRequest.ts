import { z } from 'zod';

/** Keep the inner JSON as received. Its exact UTF-8 bytes are covered by the signature. */
export const desktopBridgeRequest = z.object({
  host: z.string().max(64).regex(/\S/).describe('Configured Chrome desktop identifier, up to 64 UTF-16 code units.'),
  body: z.string()
    .max(490000)
    .regex(/\S/)
    .describe(
      'JSON text containing the share ID (`id`), positive `sequence` and the `at` timestamp in Unix milliseconds. ' +
        'Set `listen` to true for task discovery or supply the approved `origin` for a tab share. ' +
        'The limit counts UTF-16 code units.',
    ),
  signature: z.string()
    .length(64)
    .regex(/^[0-9a-fA-F]{64}$/)
    .describe('Hex HMAC-SHA256 of request/{host}/{body} using the enrolled desktop key.'),
});
