import type { z } from 'zod';
import {
  MAX_MEMORY_CONTENT_CHARACTERS,
  MAX_MEMORY_SEARCH_QUERY_CHARACTERS,
} from '../../../../../../domain/services/memory/MemoryPolicy.js';
import { CreateMemoryRequestSchema } from '../../../requests/memories/CreateMemoryRequestSchema.js';
import {
  ListMemoriesRequestSchema,
  UpdateMemoryRequestSchema,
} from '../../../requests/memories/UpdateMemoryRequestSchema.js';

function describeNormalizedText<T extends z.ZodType>(schema: T, maximum: number, allowEmpty = false): T {
  // Whitespace is trimmed before validation. Raw min/maxLength would reject valid padded input.
  // JSON Schema counts Unicode code points; the server's exact UTF-16 length limit is described below.
  const allowed = String.raw`[^\u0000-\u0008\u000b\u000c\u000e-\u001f]`;
  const nonblank = allowEmpty ? '' : String.raw`(?=\S)`;
  return schema.meta({
    description: 'Leading and trailing whitespace is trimmed. ' +
      `The resulting text must contain ${allowEmpty ? '0' : '1'}–${maximum} UTF-16 code units; ` +
      'supplementary Unicode characters count as two. C0 controls other than tab, LF and CR are rejected ' +
      'after trimming. The server enforces the exact normalized length.',
    override: ({ jsonSchema }) => {
      delete jsonSchema.minLength;
      delete jsonSchema.maxLength;
      jsonSchema.pattern = String.raw`^\s*${nonblank}${allowed}{${allowEmpty ? 0 : 1},${maximum}}\s*$`;
    },
  });
}

export const CreateMemoryHttpRequestSchema = CreateMemoryRequestSchema.extend({
  memory: describeNormalizedText(CreateMemoryRequestSchema.shape.memory, MAX_MEMORY_CONTENT_CHARACTERS),
});
export const UpdateMemoryHttpRequestSchema = UpdateMemoryRequestSchema.extend({
  memory: describeNormalizedText(UpdateMemoryRequestSchema.shape.memory, MAX_MEMORY_CONTENT_CHARACTERS),
});
export const MemoryQueryHttpSchema = describeNormalizedText(
  ListMemoriesRequestSchema.shape.query, MAX_MEMORY_SEARCH_QUERY_CHARACTERS, true,
);
