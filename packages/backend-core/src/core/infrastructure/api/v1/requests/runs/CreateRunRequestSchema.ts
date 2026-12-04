import { z } from "zod";
import { LLMSettingsSchema } from "../chat/LLMSettingsSchema.js";
import { ToolReferenceSchema } from "../chat/ToolReferenceSchema.js";
import { ContentItemSchema } from "../messages/ContentItemSchema.js";

const PositiveLimit = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const UsageLimit = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable().optional();

export const RunExecutionSettingsSchema = z.object({
  // Deprecated alias: true remains accepted for older clients; admission rejects false.
  durable: z.boolean().optional(),
  maxToolCallRounds: PositiveLimit.nullable().optional(),
  maxDurationMs: PositiveLimit.nullable().optional(),
  budget: z.object({ maxRequests: UsageLimit, maxAdmissions: UsageLimit, maxReservedInputTokens: UsageLimit,
    maxReservedOutputTokens: UsageLimit, maxReservedCostMicroUnits: UsageLimit }).strict().optional(),
  context: z.object({
    mode: z.enum(['disabled', 'auto']),
    unsupportedContent: z.enum(['pause', 'preserve', 'compact_text']).optional(),
    contextWindowTokens: PositiveLimit.optional(),
    triggerRatio: z.number().gt(0).lt(1).optional(),
    targetRatio: z.number().gt(0).lt(1).optional(),
  }).strict().optional(),
}).strict();

export const CreateRunRequestSchema = z.object({
  conversationId: z.string().min(1),
  imageEditSelection: z.object({
    model: z.string().min(1).max(200),
    maskMediaId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    maskSourceMediaId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  }).strict().describe('Apply a saved painted selection to the first image attachment through the selected editor and tool approval.').optional(),
  content: z.array(ContentItemSchema).min(1),
  instructions: z.string().nullable().optional(),
  tools: z.array(ToolReferenceSchema).nullable().optional(),
  model: z.string().min(1).optional(),
  settings: LLMSettingsSchema.nullable().optional(),
  execution: RunExecutionSettingsSchema.optional(),
  computerId: z.string().check(z.uuid()).optional(),
  workspaceIds: z.array(z.string().min(1).max(200)).max(20)
    .refine(values => new Set(values).size === values.length, 'Workspace IDs must be unique').optional(),
  prompt: z.object({
    id: z.string().min(1),
    variables: z.record(z.string(), z.string()).optional(),
  }).nullable().optional(),
  providerStreamingEnabled: z.boolean().nullable().optional(),
  stream: z.boolean().nullable().optional(),
}).strict();
