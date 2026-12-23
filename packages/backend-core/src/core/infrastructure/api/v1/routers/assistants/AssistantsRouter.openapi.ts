import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  jsonResponse,
  pathParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../shared/http/openapi/contractHelpers.js';
import { CreateAssistantRequestSchema } from '../../requests/assistants/CreateAssistantRequestSchema.js';
import { UpdateAssistantRequestSchema } from '../../requests/assistants/UpdateAssistantRequestSchema.js';
import { describeTrimmedNonblankText } from '../../../../../../shared/http/openapi/normalizedTextHttpSchema.js';
import {
  AppErrorSchema,
  DateTimeSchema,
  MessageResponseSchema,
  ToolReferenceResponseSchema,
  ToolReferenceInputSchema,
} from '../../openapi/coreSchemas.js';

export const AssistantSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    model: z.string(),
    instructions: z.string(),
    instructionsId: z.string().optional(),
    resolvedInstructions: z.string().nullish().describe('Joined instruction text included by persisted reads.'),
    createdAt: DateTimeSchema,
    externalId: z.string().nullish(),
    createdBy: z.string(),
    voiceDelegationMode: z.enum(['client', 'responses']).optional(),
    delegation: z.object({
      enabled: z.boolean(),
      mode: z.enum(['standard', 'team']).optional(),
      teamId: z.uuid().optional(),
    }).optional(),
    tools: z.array(ToolReferenceResponseSchema).nullable().optional(),
  })
  .meta({ id: 'CoreAssistant' });
const assistantParameter = pathParameter('assistantId', z.uuid());
const errors = {
  ...errorResponses(401, 403, 429, 500),
  400: jsonResponse(AppErrorSchema, 'Invalid UUID or request'),
  404: jsonResponse(AppErrorSchema, 'Assistant not found for this owner'),
};
const example = {
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Research',
  description: 'Research helper',
  model: 'configured-model',
  instructions: 'Cite primary sources.',
  createdAt: '2026-10-23T12:00:00.000Z',
  createdBy: 'user-1',
  tools: [],
};

const persistedExample = { ...example, externalId: null };

export const assistantsContract: HttpApiContract = {
  router: 'AssistantsRouter',
  tags: [{ name: 'Assistants', description: 'Private assistants scoped to their creator.' }],
  components: { schemas: { CoreAssistant: AssistantSchema } },
  paths: {
    '/': {
      get: {
        operationId: 'listAssistants',
        summary: 'List owned assistants',
        tags: ['Assistants'],
        security: readSecurity,
        responses: {
          200: jsonResponse(z.object({ assistants: z.array(AssistantSchema) }), 'Owned assistants', {
            assistants: [persistedExample],
          }),
          ...errors,
        },
      },
      post: {
        operationId: 'createAssistant',
        summary: 'Create a private assistant',
        description: 'delegation.enabled saves the default for conversations created with this Assistant. Omission leaves the preference unset; false explicitly disables delegation. This preference does not bypass server policy or the Run client capability requirement.',
        tags: ['Assistants'],
        security: writeSecurity,
        requestBody: {
          required: true,
          content: { 'application/json': {
            schema: CreateAssistantRequestSchema.extend({
              instructions: describeTrimmedNonblankText(CreateAssistantRequestSchema.shape.instructions),
              tools: z.array(ToolReferenceInputSchema).optional(),
            }),
            examples: {
              withoutDelegation: { value: {
                name: 'Research', description: 'Research helper', model: 'configured-model',
                instructions: 'Cite primary sources.', tools: [],
              } },
              enableDelegation: { value: {
                name: 'Research', description: 'Research helper', model: 'configured-model',
                instructions: 'Cite primary sources.', delegation: { enabled: true },
              } },
            },
          } },
        },
        responses: { 200: jsonResponse(AssistantSchema, 'Created assistant (unwrapped)', example), ...errors },
      },
    },
    '/{assistantId}': {
      parameters: [assistantParameter],
      get: {
        operationId: 'getAssistant',
        summary: 'Get an owned assistant',
        tags: ['Assistants'],
        security: readSecurity,
        responses: {
          200: jsonResponse(z.object({ assistant: AssistantSchema }), 'Owned assistant', { assistant: persistedExample }),
          ...errors,
        },
      },
      patch: {
        operationId: 'updateAssistant',
        summary: 'Update an owned assistant',
        description: 'At least one field is required. Null tools clears the tool selection. Omitting delegation preserves the saved preference; delegation.enabled:false disables it and true enables it. delegation:null is not accepted for Assistants. Existing conversation overrides are preserved; conversations without an override fall back to the current Assistant preference. Server policy and Run client capabilities still apply.',
        tags: ['Assistants'],
        security: writeSecurity,
        requestBody: {
          required: true,
          content: { 'application/json': {
            schema: UpdateAssistantRequestSchema.safeExtend({
              instructions: describeTrimmedNonblankText(UpdateAssistantRequestSchema.shape.instructions),
              tools: z.array(ToolReferenceInputSchema).nullable().optional(),
            }).meta({ override: { minProperties: 1 } }),
            examples: {
              updateName: { value: { name: 'Updated Research' } },
              disableDelegation: { value: { delegation: { enabled: false } } },
            },
          } },
        },
        responses: {
          200: jsonResponse(AssistantSchema, 'Updated assistant (unwrapped)', { ...example, name: 'Updated Research' }),
          ...errors,
        },
      },
      delete: {
        operationId: 'deleteAssistant',
        summary: 'Delete an owned assistant',
        tags: ['Assistants'],
        security: writeSecurity,
        responses: {
          200: jsonResponse(MessageResponseSchema, 'Deletion confirmed', {
            message: `Assistant with id ${example.id} deleted`,
          }),
          ...errors,
        },
      },
    },
  },
};
