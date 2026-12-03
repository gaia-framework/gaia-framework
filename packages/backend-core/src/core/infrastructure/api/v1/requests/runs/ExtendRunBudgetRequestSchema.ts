import { z } from 'zod';

const limit = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable().optional();
const identity = {
  idempotencyKey: z.string().trim().min(1).max(255),
  expectedRevision: z.number().int().nonnegative()
};

export const ExtendRunPolicyRequestSchema = z.object({
  ...identity,
  limits: z.object({
    maxToolCallRounds: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
    deadlineAt: z.iso.datetime({ offset: true }).nullable().optional(),
  }).strict().refine(value => Object.keys(value).length > 0)
}).strict();

export const ExtendSharedBudgetRequestSchema = z.object({
  ...identity,
  limits: z.object({
    maxRequests: limit,
    maxAdmissions: limit,
    maxReservedInputTokens: limit,
    maxReservedOutputTokens: limit,
    maxReservedCostMicroUnits: limit,
    deadlineAt: limit,
  }).strict().refine(value => Object.keys(value).length > 0)
}).strict();
