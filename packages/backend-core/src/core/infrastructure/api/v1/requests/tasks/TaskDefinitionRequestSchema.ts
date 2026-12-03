import { RunExecutionSettingsSchema } from '../runs/CreateRunRequestSchema.js';
import { z } from "zod";
import { LLMSettingsSchema } from "../chat/LLMSettingsSchema.js";

const ScheduledTaskContentItemSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
});

const ScheduleSchema = z.object({
  dueAt: z.coerce.date().optional(),
  localDateTime: z.string().min(1).optional(),
  relative: z.object({
    amount: z.number().positive(),
    unit: z.enum(["minutes", "hours", "days", "weeks", "months"]),
  }).optional(),
  recurrenceRule: z.string().min(1).optional(),
  timezone: z.string().min(1).optional(),
});

const MessagePayloadSchema = z.object({
  kind: z.literal("message"),
  content: z.array(ScheduledTaskContentItemSchema).min(1),
  subject: z.string().optional(),
  previewText: z.string().optional(),
});

const RunPayloadSchema = z.object({
  kind: z.literal("run"),
  content: z.array(ScheduledTaskContentItemSchema).min(1),
  instructions: z.string().optional(),
  model: z.string().optional(),
  settings: LLMSettingsSchema.optional(),
  providerStreamingEnabled: z.boolean().nullable().optional(),
  execution: RunExecutionSettingsSchema.optional(),
});

export const CreateTaskDefinitionRequestSchema = z.object({
  conversationId: z.string().uuid().optional(),
  executionMode: z.enum(["message", "run"]),
  conversationRoutingPolicy: z.enum(["reply_to_origin", "dedicated_conversation"]).optional(),
  deliveryChannels: z.array(z.enum(["conversation", "websocket", "email"]))
    .min(1),
  schedule: ScheduleSchema,
  payload: z.discriminatedUnion("kind", [MessagePayloadSchema, RunPayloadSchema]),
});

export const UpdateTaskDefinitionRequestSchema = z.object({
  conversationId: z.string().uuid().optional(),
  conversationRoutingPolicy: z.enum(["reply_to_origin", "dedicated_conversation"]).optional(),
  deliveryChannels: z.array(z.enum(["conversation", "websocket", "email"]))
    .min(1)
    .optional(),
  schedule: ScheduleSchema.optional(),
  payload: z.discriminatedUnion("kind", [MessagePayloadSchema, RunPayloadSchema]).optional(),
});
