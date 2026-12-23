import { z } from 'zod';
import { HttpErrorSchema, jsonResponse } from '../../../../../shared/http/openapi/contractHelpers.js';
import { ContentItemSchema } from '../requests/messages/ContentItemSchema.js';
import { ToolReferenceSchema } from '../requests/chat/ToolReferenceSchema.js';

export const DateTimeSchema = z.iso.datetime({ offset: true });
// Zod refinements are executable checks; describe the same media exclusivity in JSON Schema.
export const MessageInputHttpSchema = ContentItemSchema.meta({
  id: 'CoreMessageInput',
  override: ({ jsonSchema }) => {
    for (const alternative of jsonSchema.anyOf ?? []) {
      if (!alternative.properties?.mediaId) continue;
      alternative.oneOf = [
        {
          required: ['url'],
          properties: { url: { minLength: 1 } },
          not: { required: ['mediaId'], properties: { mediaId: {} } },
        },
        { required: ['mediaId'], properties: { mediaId: {}, url: { maxLength: 0 } } },
      ];
    }
  },
});
export const MessageResponseSchema = z.object({ message: z.string() });
export const ValidationErrorSchema = z.object({
  error: z.union([
    z.string(),
    z
      .object({
        name: z.literal('ZodError'),
        message: z.string(),
        issues: z
          .array(
            z
              .object({
                code: z.string(),
                path: z.array(z.union([z.string(), z.number()])),
                message: z.string(),
              })
              .loose(),
          )
          .optional(),
      })
      .loose(),
  ]),
  code: z.string().optional(),
});
export const validationResponse = jsonResponse(ValidationErrorSchema, 'Request validation failed');
export const AppErrorSchema = HttpErrorSchema.extend({
  status: z.number().int().optional(),
  details: z.unknown().optional(),
});
export const ToolReferenceResponseSchema = z.object({ name: z.string() });
export const ToolReferenceInputSchema = ToolReferenceSchema.extend({
  name: ToolReferenceSchema.shape.name.meta({ override: { pattern: String.raw`\S` } }),
});
export const ConversationSchema = z
  .object({
    id: z.string().optional(),
    title: z.string(),
    userId: z.string(),
    workUpdates: z.enum(['inherit', 'on_request']).optional().describe('Only on request suppresses unsolicited work updates in this chat. Fresh always wins.'),
    fresh: z.boolean().optional(),
    delegation: z.object({
      enabled: z.boolean(),
      mode: z.enum(['standard', 'team']).optional(),
      teamId: z.uuid().optional(),
    }).optional(),
    model: z.string(),
    createdAt: DateTimeSchema.optional(),
    lastActivityAt: DateTimeSchema.optional(),
    lastActivityType: z
      .enum(['user_message', 'assistant_message', 'scheduled_task_message', 'system_message'])
      .nullish(),
    pinnedAt: z.string().nullable().optional(),
    pinRevision: z.number().int().nonnegative().optional(),
    messagePagingSupported: z.boolean().optional(),
    summaryVersion: z.number().nullable().optional(),
    lastReadMessageSequence: z.number().nullable().optional(),
    latestMessageSequence: z.number().nullable().optional(),
    hasUnread: z.boolean().optional(),
    settings: z.json().optional().describe(
      'Stored conversation settings. Creation accepts arbitrary JSON without LLM-settings validation; ' +
      'adapters that forward stored JSON text may return a string. Run request settings have their own typed contract.',
    ),
    instructions: z.string().nullish(),
    assistantId: z.string().nullish(),
    projectId: z.uuid().nullish(),
    tools: z.array(ToolReferenceResponseSchema).nullable().optional(),
    source: z.string().nullish(),
    sourceConversationId: z.string().nullish(),
  })
  .meta({ id: 'CoreConversation' });

const DisplayValueSchema = z.object({
  value: z.unknown().describe('Tool-defined JSON value, filtered by display policy.'),
  redactions: z.array(z.object({ path: z.string(), reason: z.string() })).optional(),
  collapsed: z.array(z.object({ path: z.string(), label: z.string().optional(), reason: z.string() })).optional(),
});
const ApprovalCallSchema = z.object({
  providerCallId: z.string(),
  toolName: z.string(),
  toolArgumentsHash: z.string().optional(),
  summary: z.string(),
  approvalCategory: z.string().optional(),
  displayArguments: DisplayValueSchema.optional(),
  requestedPayloadPreview: z.unknown().optional(),
});
export const PendingApprovalSchema = z
  .object({
    approvalRequestId: z.string(),
    checkpointId: z.string(),
    summary: z.string(),
    status: z.enum(['pending', 'approved', 'rejected', 'expired']),
    createdAt: z.string(),
    gatedToolCalls: z.array(ApprovalCallSchema),
    completedToolCalls: z
      .array(
        ApprovalCallSchema.omit({ toolArgumentsHash: true, summary: true }).extend({
          executionStatus: z.enum(['succeeded', 'failed', 'skipped']),
          outputPreview: z.unknown().optional(),
          errorPreview: z.unknown().optional(),
        }),
      )
      .optional(),
  })
  .meta({ id: 'CorePendingRunApproval' });
const ContentIdentity = { contentItemId: z.string().optional() };
const DeliveredMedia = { ...ContentIdentity, mediaId: z.string(), url: z.string(), urlExpiresAt: z.string() };
export const MessageContentSchema = z
  .union([
    z.object({ ...ContentIdentity, type: z.enum(['text', 'reasoning_text', 'intermediate_text']), text: z.string() }),
    z.object({
      ...ContentIdentity,
      type: z.literal('tool_invocation'),
      toolInvocationId: z.string(),
      toolId: z.string(),
      functionName: z.string(),
      status: z.enum([
        'started',
        'requires_approval',
        'approved',
        'denied',
        'executing',
        'rejected',
        'cancelled',
        'completed',
        'failed',
      ]),
      displayArguments: DisplayValueSchema.optional(),
      displayResult: DisplayValueSchema.optional(),
      pendingApproval: PendingApprovalSchema.optional(),
    }),
    z.object({
      ...DeliveredMedia,
      type: z.enum(['image', 'audio', 'video', 'document']),
      editSelection: z.object({
        maskMediaId: z.string().uuid(),
        maskUrl: z.string(),
        maskUrlExpiresAt: z.string().datetime(),
      }).optional().describe('On the original user image of a painted edit, a signed preview of the saved selection.'),
    }),
    z.object({
      ...DeliveredMedia,
      type: z.literal('file'),
      fileName: z.string(),
      mimeType: z.string(),
      fileSize: z.number(),
    }),
  ])
  .meta({ id: 'CoreDeliveredMessageContent' });
export const VoiceMetadataSchema = z.object({
  sessionId: z.string(),
  kind: z.enum(['spoken', 'task_result']),
  taskId: z.string().optional(),
  contextRevision: z.number().optional(),
});
export const MessageWebSourcesSchema = z.object({
  version: z.literal(1),
  entries: z.array(z.object({
    sourceRef: z.string(),
    toolInvocationId: z.string(),
    url: z.url(),
    title: z.string().optional(),
    faviconUrl: z.url().max(2048).regex(/^https:\/\//).optional()
      .describe('Optional provider-supplied site icon. Clients use a globe when absent or unavailable; not answer evidence.'),
    observedKind: z.enum(['search_result', 'extracted_page']),
    observedAt: DateTimeSchema,
    citedInAnswer: z.boolean(),
  })),
}).describe('Saved provenance from authorized retrieval results; ordinary answer links remain in message content.').meta({ id: 'CoreMessageWebSources' });

export const MessageSchema = z
  .object({
    id: z.string().optional(),
    sequence: z.number().optional(),
    role: z.enum(['user', 'system', 'assistant']),
    content: z.array(MessageContentSchema),
    timestamp: DateTimeSchema.nullish(),
    conversationId: z.string().nullable().optional(),
    userId: z.string().optional(),
    realtime: z
      .object({
        source: z
          .object({
            sessionId: z.string().nullable().optional(),
            turnId: z.string().nullable().optional(),
            entryId: z.string().nullable().optional(),
            timelineItemId: z.string().nullable().optional(),
            contentItemId: z.string().nullable().optional(),
          })
          .nullable()
          .optional(),
      })
      .nullable()
      .optional(),
    voice: VoiceMetadataSchema.nullable().optional(),
    conversationSources: z.array(z.object({
      conversationId: z.string(), messageId: z.string(), title: z.string(), timestamp: z.string().optional(),
    })).optional(),
    webSources: MessageWebSourcesSchema.optional(),
  })
  .meta({ id: 'CoreDeliveredMessage' });

export const coreSchemaComponents = {
  CoreConversation: ConversationSchema,
  CoreDeliveredMessage: MessageSchema,
  CoreMessageWebSources: MessageWebSourcesSchema,
  CoreDeliveredMessageContent: MessageContentSchema,
  CorePendingRunApproval: PendingApprovalSchema,
  CoreValidationError: ValidationErrorSchema,
};
