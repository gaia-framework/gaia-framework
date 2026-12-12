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
  fastMode: z.boolean().optional(),
  audioUnderstanding: z.object({
    review: z.literal('range'),
    startSeconds: z.number().min(0).max(28800),
    endSeconds: z.number().positive().max(28800),
  }).strict().refine(option => option.endSeconds > option.startSeconds, 'Choose an end time after the start.').optional(),
  videoUnderstanding: z.object({
    execution: z.enum(['client', 'server']).optional(),
    review: z.enum(['auto', 'full', 'range']).optional(),
    startSeconds: z.number().min(0).max(86400).optional(),
    endSeconds: z.number().positive().max(86400).optional(),
  }).strict().refine(value => value.review === 'range'
    ? value.startSeconds !== undefined && value.endSeconds !== undefined && value.endSeconds > value.startSeconds
    : value.startSeconds === undefined && value.endSeconds === undefined,
  'Only a selected range takes startSeconds and endSeconds, with end after start.')
    .describe('Optional video processing policy from the expanded model catalog. Full and range reviews require one new video.').optional(),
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
