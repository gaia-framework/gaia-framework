import { z } from 'zod';

const PromptContentPieceSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('text'),
    text: z.string(),
  }).strict(),
  z.object({
    type: z.literal('input_variable'),
    name: z.string().trim().min(1),
  }).strict(),
]);

export const CreatePromptRequestSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().optional(),
  content: z.array(PromptContentPieceSchema),
}).strict();

export const UpdatePromptRequestSchema = z.object({
  name: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  content: z.array(PromptContentPieceSchema).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
  message: 'At least one Prompt field is required',
});
