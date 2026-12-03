import { z } from "zod";
import {
  containsInvalidMemoryControlCharacters,
  MAX_MEMORY_CONTENT_CHARACTERS,
  MAX_MEMORY_SEARCH_QUERY_CHARACTERS,
} from "../../../../../domain/services/memory/MemoryPolicy.js";

export const UpdateMemoryRequestSchema = z.object({
  memory: z.string()
    .trim()
    .min(1, "Memory content cannot be blank")
    .max(MAX_MEMORY_CONTENT_CHARACTERS)
    .refine(
      value => !containsInvalidMemoryControlCharacters(value),
      "Memory content contains unsupported control characters",
    ),
});

export const ListMemoriesRequestSchema = z.object({
  projectId: z.union([z.uuid(), z.literal('personal')]).transform(value => value === 'personal' ? null : value).optional(),
  query: z.string()
    .trim()
    .max(MAX_MEMORY_SEARCH_QUERY_CHARACTERS)
    .refine(
      value => !containsInvalidMemoryControlCharacters(value),
      "Memory search query contains unsupported control characters",
    )
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().min(1).max(2048).optional(),
});
