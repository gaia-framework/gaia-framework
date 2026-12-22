import { z } from 'zod';

const count = z.number().int().nonnegative();

// Read persisted batches through the same projection exposed by the inspection API.
export const RunDiagnosticsSchema = z.object({
  operations: z.array(z.object({
    kind: z.string(), at: z.iso.datetime({ offset: true }), status: z.string(), durationMs: count.optional(),
    name: z.string().optional(), provider: z.string().optional(), model: z.string().optional(),
    inputTokens: count.optional(), outputTokens: count.optional(), reason: z.string().optional(),
    httpStatus: count.optional(), waitMs: count.optional(), retries: count.optional(),
  })),
  context: z.record(z.string(), count).optional(), warnings: z.array(z.string()), truncated: z.boolean(),
});
