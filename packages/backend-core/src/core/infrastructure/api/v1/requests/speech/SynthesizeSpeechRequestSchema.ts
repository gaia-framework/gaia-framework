import { z } from "zod";

export const SynthesizeSpeechRequestSchema = z.object({
  text: z.string(),
  voiceName: z.string(),
  platform: z.string().optional(),
  model: z.string().optional(),
  instructions: z.string().optional(),
});