import { z } from 'zod';
import { DateTimeSchema, MessageInputHttpSchema } from '../../../openapi/coreSchemas.js';
import { SpawnSubagentRequestSchema, SubagentRunRequestSchema, SubagentIdempotencyKeySchema } from '../../../requests/subagents/SubagentRequestSchemas.js';
import { describeTrimmedNonblankText } from '../../../../../../../shared/http/openapi/normalizedTextHttpSchema.js';

const runStatus = z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']);
const runStatusDetail = z.enum(['queued_backpressure', 'queued_subagent', 'cancelling', 'waiting_for_approval',
  'waiting_for_voice_context', 'waiting_for_subagents', 'waiting_for_recovery', 'waiting_for_workspace', 'waiting_for_budget']);

export const SubagentReportSchema = z.object({
  id: z.string(), subagentId: z.string(), childRunId: z.string(), parentRunId: z.string(),
  sequence: z.number().int(), message: z.string(), createdAt: DateTimeSchema,
}).meta({ id: 'CoreSubagentReport' });

/** JSON projection from SubagentAppService; undefined persistence fields are omitted. */
export const SubagentSchema = z.object({
  id: z.string(), name: z.string(), parentRunId: z.string(), parentConversationId: z.string().optional(),
  rootRunId: z.string(), conversationId: z.string(), assistantId: z.string().optional(),
  task: z.string().optional(), latestUpdate: z.string().optional(),
  currentRunStatus: runStatus.optional(), currentRunStatusDetail: runStatusDetail.optional(),
  latestRunStatus: runStatus.optional(), latestRunStatusDetail: runStatusDetail.optional(),
  lastActivityAt: DateTimeSchema, model: z.string(), instructions: z.string(), sharedContext: z.literal('assignment'),
  state: z.enum(['open', 'closing', 'closed']), currentRunId: z.string().optional(), latestRunId: z.string().optional(),
  revision: z.number().int(), createdAt: DateTimeSchema, updatedAt: DateTimeSchema, closedAt: DateTimeSchema.optional(),
  reports: z.array(SubagentReportSchema).optional().describe('Included by the individual worker read; omitted from list/spawn/close responses.'),
  assignment: z.string().optional().describe('Original text assignment, included only by the individual worker read when available.'),
}).meta({ id: 'CoreSubagent' });

export const SpawnSubagentHttpRequestSchema = SpawnSubagentRequestSchema.extend({
  name: SpawnSubagentRequestSchema.shape.name.meta({ override: ({ jsonSchema }) => {
    delete jsonSchema.minLength;
    delete jsonSchema.maxLength;
    jsonSchema.pattern = String.raw`^\s*[^\s\p{Cc}\p{Zl}\p{Zp}](?:[^\p{Cc}\p{Zl}\p{Zp}]{0,78}[^\s\p{Cc}\p{Zl}\p{Zp}])?\s*$`;
    jsonSchema.description = 'Leading/trailing whitespace is trimmed. The persistent name must be nonblank and contain no control characters or Unicode line/paragraph separators. The server limits the normalized name to 80 UTF-16 code units; supplementary Unicode characters count as two, while JSON Schema patterns count Unicode code points.';
  } }),
  task: describeTrimmedNonblankText(SpawnSubagentRequestSchema.shape.task),
});
export const SubagentRunHttpRequestSchema = SubagentRunRequestSchema.extend({
  content: z.array(MessageInputHttpSchema).min(1).max(32),
});
export const SubagentIdempotencyKeyHttpSchema = describeTrimmedNonblankText(SubagentIdempotencyKeySchema).meta({
  param: { name: 'Idempotency-Key', in: 'header', required: true },
});

export const subagentIds = {
  worker: '11111111-1111-4111-8111-111111111111', parent: '22222222-2222-4222-8222-222222222222',
  child: '33333333-3333-4333-8333-333333333333', conversation: '44444444-4444-4444-8444-444444444444',
};
export const subagentExample = {
  id: subagentIds.worker, name: 'Specification reviewer', parentRunId: subagentIds.parent,
  parentConversationId: 'parent-conversation', rootRunId: subagentIds.parent, conversationId: subagentIds.conversation,
  task: 'Review the supplied specification.', model: 'configured-model', instructions: 'Use the assigned context.',
  sharedContext: 'assignment', state: 'open', latestRunId: subagentIds.child, latestRunStatus: 'queued',
  latestRunStatusDetail: 'queued_subagent', revision: 1, lastActivityAt: '2026-10-26T00:00:00.000Z',
  createdAt: '2026-10-26T00:00:00.000Z', updatedAt: '2026-10-26T00:00:00.000Z',
};
export const subagentRunExample = {
  id: subagentIds.child, conversationId: subagentIds.conversation, triggerMessageId: 'assignment-message', userId: 'owner-example',
  subagentId: subagentIds.worker, parentRunId: subagentIds.parent, rootRunId: subagentIds.parent,
  status: 'queued', statusDetail: 'queued_subagent', engineType: 'native',
  createdAt: '2026-10-26T00:00:00.000Z', updatedAt: '2026-10-26T00:00:00.000Z',
};
