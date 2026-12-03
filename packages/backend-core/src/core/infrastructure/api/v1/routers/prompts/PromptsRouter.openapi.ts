import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  SqliteTimestampTextSchema,
  jsonBody,
  jsonResponse,
  pathParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../shared/http/openapi/contractHelpers.js';
import { CreatePromptRequestSchema, UpdatePromptRequestSchema } from '../../requests/prompts/PromptRequestSchemas.js';
import { DateTimeSchema, MessageResponseSchema } from '../../openapi/coreSchemas.js';
import { describeTrimmedNonblankText } from '../../../../../../shared/http/openapi/normalizedTextHttpSchema.js';

const contentPieces = CreatePromptRequestSchema.shape.content.element.options;
const promptContentInputSchema = z.array(z.discriminatedUnion('type', [
  contentPieces[0],
  contentPieces[1].extend({ name: describeTrimmedNonblankText(contentPieces[1].shape.name) }),
]));

const promptTimestamp = z
  .union([DateTimeSchema, SqliteTimestampTextSchema])
  .describe('ISO 8601 timestamp, or SQLite CURRENT_TIMESTAMP text (YYYY-MM-DD HH:mm:ss) without a timezone suffix.')
  .meta({ examples: ['2026-10-23T12:00:00.000Z', '2026-10-23 12:00:00'] });

export const PromptSchema = z
  .object({
    id: z.string(),
    userId: z.string(),
    name: z.string(),
    description: z.string().nullish(),
    content: CreatePromptRequestSchema.shape.content,
    createdAt: promptTimestamp,
    updatedAt: promptTimestamp,
  })
  .meta({ id: 'CorePrompt' });
const example = {
  id: '44444444-4444-4444-8444-444444444444',
  userId: 'user-1',
  name: 'Summarize',
  description: null,
  content: [
    { type: 'text', text: 'Summarize ' },
    { type: 'input_variable', name: 'topic' },
  ],
  createdAt: '2026-10-23T12:00:00.000Z',
  updatedAt: '2026-10-23T12:00:00.000Z',
};
const errors = errorResponses(400, 401, 403, 404, 429, 500);
const listResponses = {
  200: jsonResponse(z.object({ prompts: z.array(PromptSchema) }), 'Owned prompts', { prompts: [example] }),
  ...errors,
};

export const promptsContract: HttpApiContract = {
  router: 'PromptsRouter',
  tags: [{ name: 'Prompts', description: 'Private prompt templates and input variables.' }],
  components: { schemas: { CorePrompt: PromptSchema } },
  paths: {
    '/': {
      get: {
        operationId: 'listPrompts',
        summary: 'List owned prompts',
        tags: ['Prompts'],
        security: readSecurity,
        responses: listResponses,
      },
      post: {
        operationId: 'createPrompt',
        summary: 'Create an owned prompt',
        tags: ['Prompts'],
        security: writeSecurity,
        requestBody: jsonBody(CreatePromptRequestSchema.extend({
          name: describeTrimmedNonblankText(CreatePromptRequestSchema.shape.name),
          content: promptContentInputSchema,
        }), {
          name: 'Summarize',
          content: [{ type: 'text', text: 'Summarize the topic.' }],
        }),
        responses: {
          200: jsonResponse(z.object({ prompt: PromptSchema }), 'Created prompt', { prompt: example }),
          ...errors,
        },
      },
    },
    '/user': {
      get: {
        operationId: 'listUserPrompts',
        summary: 'List owned prompts (compatibility alias)',
        tags: ['Prompts'],
        security: readSecurity,
        responses: listResponses,
      },
    },
    '/{id}': {
      parameters: [pathParameter('id', z.uuid())],
      get: {
        operationId: 'getPrompt',
        summary: 'Get an owned prompt',
        tags: ['Prompts'],
        security: readSecurity,
        responses: {
          200: jsonResponse(z.object({ prompt: PromptSchema }), 'Owned prompt', { prompt: example }),
          ...errors,
        },
      },
      put: {
        operationId: 'updatePrompt',
        summary: 'Update supplied prompt fields',
        description: 'At least one field is required; omitted fields retain their current values.',
        tags: ['Prompts'],
        security: writeSecurity,
        requestBody: jsonBody(UpdatePromptRequestSchema.safeExtend({
          name: describeTrimmedNonblankText(UpdatePromptRequestSchema.shape.name),
          content: promptContentInputSchema.optional(),
        }).meta({ override: { minProperties: 1 } }), {
          name: 'Updated template',
        }),
        responses: {
          200: jsonResponse(z.object({ prompt: PromptSchema }), 'Updated prompt', {
            prompt: { ...example, name: 'Updated template' },
          }),
          ...errors,
        },
      },
      delete: {
        operationId: 'deletePrompt',
        summary: 'Delete an owned prompt',
        tags: ['Prompts'],
        security: writeSecurity,
        responses: {
          200: jsonResponse(MessageResponseSchema, 'Deletion confirmed', { message: 'Prompt deleted' }),
          ...errors,
        },
      },
    },
  },
};
