import { ConversationPinRequest } from '../../../requests/conversations/ConversationNavigation.js';
import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  HttpErrorSchema,
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../../shared/http/openapi/contractHelpers.js';
import { CreateConversationRequestSchema } from '../../../requests/conversations/CreateConversationRequestSchema.js';
import { UpdateConversationRequestSchema } from '../../../requests/conversations/UpdateConversationRequestSchema.js';
import { MarkConversationReadRequestSchema } from '../../../requests/conversations/MarkConversationReadRequestSchema.js';
import { UpdateConversationRecallPreferenceRequestSchema } from '../../../requests/conversations/UpdateConversationRecallPreferenceRequestSchema.js';
import { AddMessageRequestSchema } from '../../../requests/messages/AddMessageRequestSchema.js';
import { InteractiveStateParams, InteractiveStateSchema, InteractiveStateUpdateSchema } from '../../../requests/messages/InteractiveStateSchema.js';
import { savedWebMessageExample } from '../../../openapi/messageExamples.js';
import {
  AppErrorSchema,
  ConversationSchema,
  MessageInputHttpSchema,
  MessageResponseSchema,
  MessageSchema,
  coreSchemaComponents,
  validationResponse,
} from '../../../openapi/coreSchemas.js';

export const ConversationListSchema = z.object({
  conversations: z.array(ConversationSchema),
  continuation: z.object({ userEvents: z.object({ cursor: z.number().int() }) }),
});
export const ConversationReadSchema = z.object({
  conversationId: z.string(),
  lastReadMessageSequence: z.number().nullable(),
});
const recallPreference = z.object({ enabled: z.boolean(), available: z.boolean() });
const errors = errorResponses(401, 403, 429, 500);
const privateStateHeaders = {
  'Cache-Control': {
    description: 'Do not cache private answer selections.',
    schema: { type: 'string' as const, const: 'private, no-store' },
  },
};
const interactiveAnswerMissing = jsonResponse(HttpErrorSchema, 'Answer does not exist or is not owned by this user', {
  error: 'Interactive answer not found.', status: 404,
});
const example = {
  id: 'conversation-1',
  title: 'Research',
  userId: 'user-1',
  model: 'configured-model',
  createdAt: '2026-10-23T12:00:00.000Z',
  hasUnread: false,
};
const messageErrors = {
  ...errors,
  403: jsonResponse(z.union([MessageResponseSchema, HttpErrorSchema]), 'Conversation ownership or middleware authorization failure', {
    message: 'Not authorized to access this conversation',
  }),
  404: jsonResponse(MessageResponseSchema, 'Conversation not found', { message: 'Conversation not found' }),
};
const managedConversationExample = {
  error: 'Use the Subagents API to manage this Conversation.', code: 'subagent_conversation_managed', status: 409,
};
const managedConversationConflict = jsonResponse(AppErrorSchema, 'Child conversations must be managed through the Subagents API', managedConversationExample);
const mutationOwnershipMiss = jsonResponse(AppErrorSchema, 'Conversation absent or inaccessible to this owner', {
  error: 'Conversation not found', status: 404,
});

export const conversationsContract: HttpApiContract = {
  router: 'ConversationRouter',
  tags: [
    {
      name: 'Conversations',
      description: 'Conversation state, recall preferences, read positions and persisted messages.',
    },
  ],
  components: { schemas: coreSchemaComponents },
  paths: {
    '/': {
      get: {
        operationId: 'listConversations',
        summary: 'Hydrate the user’s conversation list',
        description:
          'source and sourceConversationId apply together. The continuation cursor resumes the separate user-event stream.',
        tags: ['Conversations'],
        security: readSecurity,
        parameters: [queryParameter('source', z.string()), queryParameter('sourceConversationId', z.string())],
        responses: {
          200: jsonResponse(ConversationListSchema, 'Conversations and user-event continuation', {
            conversations: [example],
            continuation: { userEvents: { cursor: 42 } },
          }),
          ...errors,
        },
      },
      post: {
        operationId: 'createConversation',
        summary: 'Create a conversation',
        description:
          'Omit fresh to use the account default for new chats. Set fresh to true to keep the transcript out of cross-chat recall and background learning and to disable saved memories for this chat. The owner is taken from authentication. Bot source routing requires an authorized bot service session. A valid Client-Mutation-Id is echoed through conversation events. Omitting delegation copies the selected Assistant preference at creation; delegation.enabled:false saves an explicit disabled override, and true enables it. delegation:null is not accepted on creation. Server policy and Run client capabilities still apply.',
        tags: ['Conversations'],
        security: writeSecurity,
        parameters: [
          z
            .string()
            .optional()
            .meta({
              param: {
                name: 'Client-Mutation-Id',
                in: 'header',
                required: false,
                description: 'Optional UUID-shaped mutation correlation identifier; malformed values are ignored.',
              },
            }),
        ],
        requestBody: {
          required: true,
          content: { 'application/json': {
            schema: CreateConversationRequestSchema.omit({ userId: true }),
            examples: {
              assistantDefault: { value: { title: 'Research', model: 'configured-model', assistantId: '44444444-4444-4444-8444-444444444444' } },
              withoutProjectAssistant: { value: { title: 'Independent review', model: 'configured-model', projectId: '44444444-4444-4444-8444-444444444444', assistantId: null } },
              projectChat: { value: { title: 'Aurora planning', model: 'configured-model', projectId: '44444444-4444-4444-8444-444444444444', instructions: 'Keep replies concise.' } },
              freshChat: { value: { title: 'Fresh chat', model: 'configured-model', fresh: true } },
              disableDelegation: { value: { title: 'Research', model: 'configured-model', delegation: { enabled: false } } },
            },
          } },
        },
        responses: {
          200: jsonResponse(ConversationSchema, 'Created conversation', example),
          ...errors,
          400: validationResponse,
          403: jsonResponse(AppErrorSchema, 'Invalid bot-source authority'),
          404: jsonResponse(AppErrorSchema, 'Selected Assistant or Project not found for this owner'),
          409: jsonResponse(AppErrorSchema, 'Project assignment requires a private chat'),
        },
      },
    },
    '/recall/preferences': {
      get: {
        operationId: 'getConversationRecallPreferences',
        summary: 'Get conversation recall preferences',
        tags: ['Conversations'],
        security: readSecurity,
        responses: {
          200: jsonResponse(recallPreference, 'Recall preference and feature availability', {
            enabled: true,
            available: true,
          }),
          ...errors,
        },
      },
      patch: {
        operationId: 'updateConversationRecallPreferences',
        summary: 'Enable or disable conversation recall',
        tags: ['Conversations'],
        security: writeSecurity,
        requestBody: jsonBody(UpdateConversationRecallPreferenceRequestSchema, { enabled: true }),
        responses: {
          200: jsonResponse(recallPreference, 'Updated recall preference', { enabled: true, available: true }),
          400: validationResponse,
          ...errors,
        },
      },
    },
    '/{conversationId}': {
      parameters: [pathParameter('conversationId')],
      get: {
        operationId: 'getConversation',
        summary: 'Get an owned conversation',
        tags: ['Conversations'],
        security: readSecurity,
        responses: {
          200: jsonResponse(ConversationSchema, 'Owned conversation', example),
          ...errorResponses(404),
          ...errors,
        },
      },
      put: {
        operationId: 'updateConversation',
        summary: 'Update supplied conversation fields',
        description: 'Omitting fresh preserves the current memory setting. Turning Fresh off allows recall to reindex the transcript. Omitting delegation preserves the saved override. delegation.enabled:false explicitly disables delegation; true enables it. delegation:null removes the override so future Runs fall back to the current selected Assistant preference (disabled when absent). Cleared delegation is omitted from Conversation reads, rather than returned as null. Server policy and Run client capabilities still apply.',
        tags: ['Conversations'],
        security: writeSecurity,
        requestBody: {
          required: true,
          content: { 'application/json': {
            schema: UpdateConversationRequestSchema,
            examples: {
              updateTitle: { value: { title: 'Updated research' } },
              optOutOfMemory: { value: { fresh: true } },
              disableDelegation: { value: { delegation: { enabled: false } } },
              inheritAssistant: { value: { delegation: null } },
            },
          } },
        },
        responses: {
          200: jsonResponse(MessageResponseSchema, 'Update confirmed', {
            message: 'Conversation updated successfully',
          }),
          400: validationResponse,
          ...errors,
          404: mutationOwnershipMiss,
          409: managedConversationConflict,
        },
      },
      delete: {
        operationId: 'deleteConversation',
        summary: 'Delete an owned conversation',
        tags: ['Conversations'],
        security: writeSecurity,
        responses: {
          200: jsonResponse(MessageResponseSchema, 'Deletion confirmed', {
            message: 'Conversation deleted successfully',
          }),
          ...errors,
          409: {
            description: 'Child conversation is managed, or delegated tasks are still closing; retry pending cleanup after settlement',
            content: { 'application/json': { schema: AppErrorSchema, examples: {
              managedConversation: { value: managedConversationExample },
              cleanupPending: { value: { error: 'Child tasks are still closing. Retry deletion after they settle.', code: 'subagent_cleanup_pending', status: 409 } },
            } } },
          },
        },
      },
    },
    '/{conversationId}/pin': {
      parameters: [pathParameter('conversationId')],
      put: {
        operationId: 'setConversationPin',
        summary: 'Set a private conversation pin without changing activity or read state',
        tags: ['Conversations'],
        security: writeSecurity,
        requestBody: jsonBody(ConversationPinRequest, { pinned: true, pinRevision: 0 }),
        responses: {
          200: jsonResponse(ConversationSchema, 'Current conversation', { ...example, pinRevision: 1, pinnedAt: example.createdAt }),
          ...errors,
          400: validationResponse,
          404: mutationOwnershipMiss,
          409: jsonResponse(AppErrorSchema, 'Conflicting pin revision', { error: 'Pin changed', status: 409 }),
        },
      },
    },
    '/{conversationId}/messages/page': {
      parameters: [pathParameter('conversationId')],
      get: {
        operationId: 'pageConversationMessages',
        summary: 'Load a bounded chronological page or locate an exact message',
        tags: ['Conversations'],
        security: readSecurity,
        parameters: [
          queryParameter('limit', z.coerce.number().int().min(1).max(100), 'Page size, default 50'),
          queryParameter('before', z.string(), 'Older cursor'),
          queryParameter('after', z.string(), 'Newer cursor'),
          queryParameter('aroundMessageId', z.string(), 'Anchor instead of a cursor'),
          queryParameter('sourceConversationId', z.string(), 'Originating conversation for a cited source'),
          queryParameter('answerMessageId', z.string(), 'Originating answer for a cited source'),
          queryParameter('includeIntermediate', z.enum(['true', 'false']), 'Include intermediate text'),
        ],
        responses: {
          200: jsonResponse(z.object({
            messages: z.array(MessageSchema),
            olderCursor: z.string().nullable(),
            newerCursor: z.string().nullable(),
            latestMessageSequence: z.number().nullable(),
            atLatest: z.boolean(),
          }), 'Conversation window', { messages: [], olderCursor: null, newerCursor: null, latestMessageSequence: null, atLatest: true }),
          ...errors,
          400: validationResponse,
          404: mutationOwnershipMiss,
          409: jsonResponse(AppErrorSchema, 'Stale history cursor', { error: 'History changed', status: 409 }),
        },
      },
    },
    '/{conversationId}/read': {
      parameters: [pathParameter('conversationId')],
      post: {
        operationId: 'markConversationRead',
        summary: 'Advance the read position',
        description: 'Omitting readThroughSequence marks through the current message sequence.',
        tags: ['Conversations'],
        security: writeSecurity,
        requestBody: { ...jsonBody(MarkConversationReadRequestSchema, { readThroughSequence: 12 }), required: false },
        responses: {
          200: jsonResponse(ConversationReadSchema, 'Updated read position', {
            conversationId: 'conversation-1',
            lastReadMessageSequence: 12,
          }),
          400: validationResponse,
          ...errorResponses(404),
          ...errors,
        },
      },
    },
    '/{conversationId}/clear': {
      parameters: [pathParameter('conversationId')],
      post: {
        operationId: 'clearConversationContext',
        summary: 'Clear the conversation context',
        tags: ['Conversations'],
        security: writeSecurity,
        responses: {
          200: jsonResponse(MessageResponseSchema, 'Context cleared', { message: 'Conversation context cleared' }),
          ...errors,
          404: mutationOwnershipMiss,
          409: managedConversationConflict,
        },
      },
    },
    '/{conversationId}/model': {
      parameters: [pathParameter('conversationId')],
      patch: {
        operationId: 'updateConversationModel',
        summary: 'Select the conversation model',
        tags: ['Conversations'],
        security: writeSecurity,
        requestBody: jsonBody(z.object({ model: z.string() }), { model: 'configured-model' }),
        responses: {
          200: jsonResponse(MessageResponseSchema, 'Model updated', {
            message: 'Conversation model updated successfully',
          }),
          ...errors,
          404: mutationOwnershipMiss,
          409: managedConversationConflict,
        },
      },
    },
    '/{conversationId}/messages/{messageId}/interactive-state/{invocationId}': {
      parameters: [
        pathParameter('conversationId', InteractiveStateParams.shape.conversationId),
        pathParameter('messageId', InteractiveStateParams.shape.messageId),
        pathParameter('invocationId', InteractiveStateParams.shape.invocationId),
      ],
      get: {
        operationId: 'getInteractiveState',
        summary: 'Read private selections for a saved interactive answer',
        description: 'Requires an owned chat and a completed interactive answer in this assistant message. Revision zero and empty values indicate no saved selections. State is separate from the transcript.',
        tags: ['Conversations'],
        security: readSecurity,
        responses: {
          200: {
            ...jsonResponse(InteractiveStateSchema, 'Current selections', { revision: 0, values: {} }),
            headers: privateStateHeaders,
          },
          400: jsonResponse(HttpErrorSchema, 'Invalid identifiers', { error: 'Invalid interactive answer identifiers.' }),
          404: interactiveAnswerMissing,
          ...errors,
        },
      },
      put: {
        operationId: 'putInteractiveState',
        summary: 'Replace or reset private selections for a saved interactive answer',
        description: 'Send the last observed revision and a map keyed by control ID. Values are checkbox booleans as strings, zero-based choice index strings, valid slider positions as strings or checklist bit strings in item order. Legacy checklists use section0, section1 and so on. Free text and dates are rejected. Empty values reset selections and advance the revision.',
        tags: ['Conversations'],
        security: writeSecurity,
        requestBody: jsonBody(InteractiveStateUpdateSchema, { revision: 0, values: { packing: '101', nights: '4' } }),
        responses: {
          200: {
            ...jsonResponse(InteractiveStateSchema, 'Saved selections', { revision: 1, values: { packing: '101', nights: '4' } }),
            headers: privateStateHeaders,
          },
          400: jsonResponse(HttpErrorSchema, 'Invalid identifier, revision or control value', {
            error: 'Invalid interactive answer selection.', status: 400,
          }),
          404: interactiveAnswerMissing,
          409: jsonResponse(HttpErrorSchema, 'Another update won. Read the current revision before retrying.', {
            error: 'This answer changed on another device. Reload the latest selections.', status: 409,
          }),
          ...errors,
        },
      },
    },
    '/{conversationId}/messages': {
      parameters: [pathParameter('conversationId')],
      get: {
        operationId: 'listConversationMessages',
        summary: 'Read persisted conversation messages',
        description:
          'Messages are returned in ascending sequence order. Saved assistant web answers may include optional webSources provenance, matching Run result and recovery delivery. The HTTP query parser supplies string values; a numeric limit is currently ignored by the persistence adapter.',
        tags: ['Conversations'],
        security: readSecurity,
        parameters: [
          queryParameter('sessionId', z.string(), 'Filter by realtime session'),
          queryParameter('includeIntermediate', z.enum(['true', 'false']), 'Include persisted intermediate text'),
        ],
        responses: {
          200: jsonResponse(z.array(MessageSchema), 'Delivered message DTOs with expiring media URLs', [
            {
              id: 'message-1',
              role: 'user',
              content: [{ type: 'text', text: 'Hello' }],
              conversationId: 'conversation-1',
            },
            savedWebMessageExample,
          ]),
          ...messageErrors,
        },
      },
      post: {
        operationId: 'addConversationMessage',
        summary: 'Persist a user message',
        description:
          'Persists a message without starting a Run. Content media requires exactly one of url or mediaId for each media item. For a painted edit, use Run creation with the original image and a separate imageEditSelection.',
        tags: ['Conversations'],
        security: writeSecurity,
        requestBody: jsonBody(AddMessageRequestSchema.extend({ content: z.array(MessageInputHttpSchema) }), {
          content: [{ type: 'text', text: 'Hello' }],
        }),
        responses: {
          200: { description: 'Message saved; empty response body' },
          400: validationResponse,
          ...messageErrors,
          404: jsonResponse(z.union([MessageResponseSchema, AppErrorSchema]), 'Conversation absent at the controller check, or inaccessible to the authenticated owner at the application recheck', { message: 'Conversation not found' }),
          409: managedConversationConflict,
          422: jsonResponse(AppErrorSchema, 'Invalid attachment data or an internal edit mask supplied as a standalone image', {
            error: 'Attach the original image and supply its painted selection separately.', code: 'image_edit_invalid_mask', status: 422,
          }),
        },
      },
    },
  },
};
