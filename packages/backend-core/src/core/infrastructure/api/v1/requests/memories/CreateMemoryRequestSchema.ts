import { z } from "zod";
import {
  containsInvalidMemoryControlCharacters,
  MAX_MEMORY_CONTENT_CHARACTERS,
} from "../../../../../domain/services/memory/MemoryPolicy.js";

export const CreateMemoryRequestSchema = z.object({
  projectId: z.uuid().optional(),
  memory: z.string()
    .trim()
    .min(1, "Memory content cannot be blank")
    .max(MAX_MEMORY_CONTENT_CHARACTERS)
    .refine(
      (value) => !containsInvalidMemoryControlCharacters(value),
      "Memory content contains unsupported control characters",
    ),
});
