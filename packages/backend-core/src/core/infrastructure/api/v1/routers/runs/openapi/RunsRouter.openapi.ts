import { z } from 'zod';
import { ConversationInspectionId, ExperienceSchema, FeedbackSchema, RunInspectionIdSchema } from '../../../requests/runs/RunInspectionRequestSchema.js';
import { ConversationInspectionSchema, RunInspectionSchema, inspectionExample } from './RunInspection.openapi.js';
import { RunCompanionRequestSchema } from '../../../requests/runs/RunCompanionRequestSchema.js';
import { VoiceCompanionDirectionSchema } from '../../../requests/voice/VoiceSessionHttpRequestSchemas.js';
import { ActiveRunsOnlyQuerySchema, HasSubagentsQuerySchema } from '../../../requests/runs/ListRunsRequestSchema.js';

import { teamRunPaths } from '../../subagents/openapi/AgentTeams.openapi.js';
import { subagentRunPaths } from '../../subagents/openapi/SubagentRunAliases.openapi.js';
import { SubagentReportSchema, SubagentSchema, subagentIds } from '../../subagents/openapi/SubagentSchemas.openapi.js';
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
import {
  DateTimeSchema,
  MessageContentSchema,
  MessageSchema,
  MessageWebSourcesSchema,
  PendingApprovalSchema,
  VoiceMetadataSchema,
} from '../../../openapi/coreSchemas.js';
import {
  CreateRunHttpRequestSchema,
  RunExecutionSettingsSchema,
  RunPolicyRevisionSchema,
  RunPolicyExtensionHttpRequestSchema,
  SharedBudgetExtensionHttpRequestSchema,
  SharedExecutionBudgetSchema,
  RunExecutionStatusSchema,
  RunRecoveryRequiredEventSchema,
  RunBudgetRequiredEventSchema,
  RunResumeFailureSchema,
  RunResumeReceiptSchema,
  RunToolResultSchema,
} from './DurableRunSchemas.openapi.js';
import {
  durableRunRequestExample,
  recoveryStreamExample,
  budgetPauseStreamExample,
  runExecutionStatusExample,
  runResumeConflictExamples,
  runToolResultExample,
} from './DurableRunExamples.openapi.js';
import { savedWebMessageExample } from '../../../openapi/messageExamples.js';

export const RunCompletedEventSchema = z.object({
  runId: z.string(),
  resultMessageId: z.string().optional(),
  message: MessageSchema.optional(),
}).describe('JSON data inside a run.completed SSE frame. Saved web answers include the canonical message; older or non-web events may omit it.')
  .meta({ id: 'CoreRunCompletedEvent' });

const runStatus = z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']);
const runStatusDetail = z.enum([
  'queued_backpressure',
  'queued_subagent',
  'cancelling',
  'waiting_for_approval',
  'waiting_for_voice_context',
  'waiting_for_subagents',
  'waiting_for_recovery',
  'waiting_for_budget',
  'waiting_for_workspace',
]);
export const RunSchema = z
  .object({
    id: z.string(),
    conversationId: z.string(),
    triggerMessageId: z.string(),
    userId: z.string(),
    projectId: z.string().nullish().describe('Project at Run admission; retained after the conversation moves or its project is deleted.'),
    subagentId: z.string().nullish().describe('Child worker identity; ordinary persisted Runs may return null.'),
    parentRunId: z.string().nullish(),
    rootRunId: z.string().nullish(),
    origin: z.enum(['interactive', 'schedule', 'device_rule', 'watcher', 'workflow']).nullish(),
    workflowRunId: z.string().nullish(),
    workflowStepId: z.string().nullish(),
    workflowOperationId: z.string().nullish(),
    watcherId: z.string().nullish(),
    watcherCheckId: z.string().nullish(),
    taskDefinitionId: z.string().nullish(),
    taskExecutionId: z.string().nullish(),
    deviceEventWatcherId: z.string().nullish(),
    deviceEventId: z.string().nullish(),
    status: runStatus,
    statusDetail: runStatusDetail.optional(),
    cancelRequestedAt: DateTimeSchema.optional(),
    engineType: z.enum(['native', 'temporal']),
    engineExecutionId: z.string().optional(),
    resultMessageId: z.string().optional(),
    errorMessage: z.string().optional(),
    errorCode: z.string().optional(),
    errorRetryable: z.boolean().optional(),
    createdAt: DateTimeSchema,
    updatedAt: DateTimeSchema,
    completedAt: DateTimeSchema.optional(),
  })
  .meta({ id: 'CoreRun' });
export const RunRecoverySchema = z
  .object({
    runId: z.string(),
    conversationId: z.string(),
    status: runStatus,
    statusDetail: runStatusDetail.optional(),
    latestSequence: z.number(),
    partialMessage: z
      .object({
        messageId: z.string().nullable().optional(),
        contentItems: z.array(MessageContentSchema),
        voice: VoiceMetadataSchema.optional(),
        webSources: MessageWebSourcesSchema.optional(),
      })
      .nullable(),
    resultMessageId: z.string().nullable().optional(),
    errorMessage: z.string().nullable().optional(),
    errorCode: z.string().nullable().optional(),
    errorRetryable: z.boolean().nullable().optional(),
    pendingApproval: PendingApprovalSchema.nullable().optional(),
    voiceContext: z
      .object({
        sessionId: z.string(),
        taskId: z.string(),
        taskRevision: z.number(),
        holdId: z.string(),
        answerFailure: z.object({ commandId: z.string() }).optional(),
        question: z.string(),
      })
      .optional(),
  })
  .meta({ id: 'CoreRunRecovery' });
export const RunResultSchema = z
  .object({
    runId: z.string(),
    status: runStatus,
    message: MessageSchema.optional(),
    errorMessage: z.string().optional(),
    errorCode: z.string().optional(),
    errorRetryable: z.boolean().optional(),
  })
  .meta({ id: 'CoreRunResult' });
export const CreateRunResponseSchema = z.object({
  runId: z.string(),
  conversationId: z.string(),
  triggerMessageId: z.string(),
  status: z.string(),
});
export const RunFailureSchema = z
  .object({ code: z.string(), message: z.string(), retryable: z.boolean() })
  .meta({ id: 'CoreRunCreationFailure' });
export const RunCancellationSchema = z.object({ runId: z.string(), status: z.enum(['cancelling', 'cancelled']) });
const idParameter = pathParameter('runId');
const errors = errorResponses(400, 401, 403, 404, 429, 500);
const createErrors = Object.fromEntries(
  [400, 401, 403, 404, 408, 409, 422, 429, 500, 502, 503, 504].map((status) => [
    status,
    jsonResponse(
      z.union([RunFailureSchema, HttpErrorSchema]),
      'Request rejected, authentication failure or provider failure',
      status === 400
        ? { code: 'invalid_run_request', message: 'The Run request is invalid.', retryable: false }
        : undefined,
    ),
  ]),
);
const example = {
  id: 'run-1',
  conversationId: 'conversation-1',
  triggerMessageId: 'message-1',
  userId: 'user-1',
  status: 'queued',
  engineType: 'native',
  createdAt: '2026-10-23T12:00:00.000Z',
  updatedAt: '2026-10-23T12:00:00.000Z',
};
const streamExample =
  'retry: 3000\n\nid: 1\nevent: run.created\ndata: {"runId":"run-1"}\n\n: keep-alive 1792756800000\n\nid: 2\nevent: run.completed\ndata: {"runId":"run-1","resultMessageId":"message-2"}\n\n';
const TeamUpdateEventSchema = z.object({ revision: z.number().int().positive() }).meta({ id: 'CoreTeamUpdateEvent' });
const SubagentStateEventSchema = z.object({ subagent: SubagentSchema }).meta({ id: 'CoreSubagentStateEvent' });
const SubagentProgressEventSchema = z.object({ subagentId: z.string(), report: SubagentReportSchema }).meta({ id: 'CoreSubagentProgressEvent' });
const progressStreamExample = `id: 4\nevent: subagent.progress\ndata: ${JSON.stringify({
  subagentId: subagentIds.worker, report: { id: 'report-example', subagentId: subagentIds.worker,
    childRunId: subagentIds.child, parentRunId: subagentIds.parent, sequence: 1,
    message: 'The specification review is complete.', createdAt: '2026-10-26T00:00:00.000Z' },
})}\n\n`;

export const runsContract: HttpApiContract = {
  router: 'RunsRouter',
  tags: [{ name: 'Runs', description: 'Durable AI execution, replay, results and human tool approvals.' }],
  components: {
    schemas: {
      CoreRun: RunSchema,
      CoreRunInspection: RunInspectionSchema,
      CoreRunRecovery: RunRecoverySchema,
      CoreRunResult: RunResultSchema,
      CoreRunCreationFailure: RunFailureSchema,
      CoreResolvedRunExecutionSettings: RunExecutionSettingsSchema,
      CoreRunExecutionStatus: RunExecutionStatusSchema,
      CoreRunPolicyRevision: RunPolicyRevisionSchema,
      CoreSharedExecutionBudget: SharedExecutionBudgetSchema,
      CoreRunToolResult: RunToolResultSchema,
      CoreRunResumeReceipt: RunResumeReceiptSchema,
      CoreRunResumeFailure: RunResumeFailureSchema,
      CoreRunRecoveryRequiredEvent: RunRecoveryRequiredEventSchema,
      CoreRunCompletedEvent: RunCompletedEventSchema,
      CoreRunBudgetRequiredEvent: RunBudgetRequiredEventSchema,
      CoreTeamUpdateEvent: TeamUpdateEventSchema,
      CoreSubagentStateEvent: SubagentStateEventSchema,
      CoreSubagentProgressEvent: SubagentProgressEventSchema,
    },
  },
  paths: {
    ...teamRunPaths,
    ...subagentRunPaths,
    '/': {
      post: {
        operationId: 'createRun',
        summary: 'Create and queue an AI Run',
        description:
          'HTTP returns a 202 receipt. Observe progress through the separate SSE endpoint; stream/providerStreamingEnabled configure provider behavior. Media inputs require exactly one of url or mediaId. New audio or video attachments require a model advertising the corresponding input modality (422 unsupported_media_input). Exceeding a published attachment count or combined inline byte limit returns 422 media_input_too_large. Earlier recordings unsupported by the selected model are represented by a text notice. All available task Run models use checkpointed execution. An unavailable model returns 422 run_model_unavailable. Optional execution settings choose round/duration limits, shared usage budgets and context management; the deprecated durable:true alias is accepted and durable:false is rejected with 422; null disables a limit, while omission inherits backend policy. Backend policy can reject unsupported execution settings with 422 run_execution_policy_rejected. workspaceIds optionally attaches up to 20 distinct owned workspaces. Execution settings are retained across worker restarts and recovery. Subagent tools follow server policy and the delegation settings of the conversation or its assistant.',
        tags: ['Runs'],
        security: writeSecurity,
        requestBody: jsonBody(CreateRunHttpRequestSchema, durableRunRequestExample),
        responses: {
          202: jsonResponse(CreateRunResponseSchema, 'Queued Run receipt', {
            runId: 'run-1',
            conversationId: 'conversation-1',
            triggerMessageId: 'message-1',
            status: 'queued',
          }),
          ...createErrors,
        },
      },
      get: {
        operationId: 'listRuns',
        summary: 'List Runs for an owned conversation',
        description: 'Returns newest Runs first. With activeOnly=true, filters to queued and running Runs before applying limit, including paused approvals and clarification/recovery waits. Omission or false retains terminal Runs in the listing.',
        tags: ['Runs'],
        security: readSecurity,
        parameters: [
          queryParameter('conversationId', z.string().min(1), 'Required conversation identifier', true),
          queryParameter('limit', z.number().int().min(1).max(200).default(50)),
          queryParameter('activeOnly', ActiveRunsOnlyQuerySchema, 'Only queued and running Runs; applied before limit. Defaults to false.'),
          queryParameter('hasSubagents', HasSubagentsQuerySchema, 'Filter parent Runs by the presence of associated workers; omit for all Runs.'),
        ],
        responses: {
          200: jsonResponse(z.object({ runs: z.array(RunSchema) }), 'Runs scoped to the conversation owner', {
            runs: [example],
          }),
          ...errors,
        },
      },
    },
    '/{runId}': {
      parameters: [idParameter],
      get: {
        operationId: 'getRun',
        summary: 'Get an owned Run',
        tags: ['Runs'],
        security: readSecurity,
        responses: { 200: jsonResponse(RunSchema, 'Run lifecycle state', example), ...errors },
      },
    },
    '/{runId}/recovery': {
      parameters: [idParameter],
      get: {
        operationId: 'getRunRecovery',
        summary: 'Recover partial message and approval state',
        description: 'For saved web answers, partialMessage includes the persisted webSources and canonical content. Before a saved result exists, partialMessage may contain only in-progress content or be null.',
        tags: ['Runs'],
        security: readSecurity,
        responses: {
          200: {
            description: 'Recovery snapshot with delivery-ready media URLs',
            content: { 'application/json': { schema: RunRecoverySchema, examples: {
              inProgress: { value: {
                runId: 'run-1', conversationId: 'conversation-1', status: 'running', latestSequence: 12,
                partialMessage: { contentItems: [{ type: 'text', text: 'Partial answer' }] },
              } },
              savedWebAnswer: { value: {
                runId: 'run-1', conversationId: 'conversation-1', status: 'completed', latestSequence: 13,
                resultMessageId: savedWebMessageExample.id,
                partialMessage: {
                  messageId: savedWebMessageExample.id,
                  contentItems: savedWebMessageExample.content,
                  webSources: savedWebMessageExample.webSources,
                },
              } },
            } } },
          },
          ...errors,
        },
      },
    },
    '/{runId}/tool-results/{checkpointId}/{providerCallId}': {
      parameters: [idParameter, pathParameter('checkpointId'), pathParameter('providerCallId')],
      get: {
        operationId: 'getRunToolResult',
        summary: 'Retrieve an original durable tool result',
        description:
          'Returns a completed durable-checkpoint tool call for the authenticated Run owner. Output and error preserve the original JSON value, including null; absent values are omitted. Output media references are resolved for delivery. Missing or unowned Runs, mismatched/non-durable checkpoints and calls without a terminal result all return the same 404. There is no paging or result truncation at this HTTP endpoint.',
        tags: ['Runs'],
        security: readSecurity,
        responses: {
          200: jsonResponse(RunToolResultSchema, 'Original succeeded, failed or skipped tool result', runToolResultExample),
          ...errorResponses(401, 403, 429, 500),
          404: jsonResponse(HttpErrorSchema, 'Tool result missing or inaccessible', { error: 'Tool result not found' }),
          501: jsonResponse(HttpErrorSchema, 'The configured Run service does not support tool result retrieval', { error: 'Tool result retrieval is unavailable' }),
        },
      },
    },
    '/conversations/{conversationId}/inspection': {
      parameters: [pathParameter('conversationId', ConversationInspectionId)],
      get: {
        operationId: 'getConversationInspection', tags: ['Runs'], security: readSecurity,
        summary: 'Inspect one page of an owned conversation',
        description: 'Newest first. Totals include the returned turns and owned descendants once. Partial pages have missing or bounded records. Unknown query parameters are rejected.',
        parameters: [queryParameter('before', RunInspectionIdSchema, 'Exclusive cursor from nextBefore on the preceding page.')],
        responses: {
          200: {
            ...jsonResponse(ConversationInspectionSchema, 'Conversation page', {
              conversationId: 'example', turns: [], models: [], toolCalls: 0, childRuns: 0, modelSwitches: 0, partial: false,
              usage: { reservations: 0, unpriced: 0, missingTokenReports: 0 },
              childUsage: { reservations: 0, unpriced: 0, missingTokenReports: 0 },
            }),
            headers: { 'Cache-Control': { schema: { type: 'string', const: 'private, no-store' } } },
          },
          ...errorResponses(400, 401, 403, 404, 429, 500, 501),
        },
      },
    },
    '/experience/config': {
      get: {
        operationId: 'getRunExperienceConfig', tags: ['Runs'], security: readSecurity,
        summary: 'Discover inspection availability and client sampling policy',
        responses: {
          200: {
            ...jsonResponse(z.object({
              sampleRate: z.number().min(0).max(1), inspectionEnabled: z.boolean(),
              conversationInspectionEnabled: z.boolean().optional(), coverageEnabled: z.boolean().optional(),
            }),
              'Sampling policy', { sampleRate: 0, inspectionEnabled: true }),
            headers: { 'Cache-Control': { schema: { type: 'string', const: 'private, no-store' } } },
          },
          ...errorResponses(401, 403, 429, 500),
        },
      },
    },
    '/experience': {
      post: {
        operationId: 'recordRunExperience', tags: ['Runs'], security: writeSecurity,
        summary: 'Submit an opt-in batch of content-free client timings',
        description: 'If sampling is disabled, valid batches are acknowledged and discarded.',
        requestBody: jsonBody(ExperienceSchema, { platform: 'web', samples: [{ stage: 'first_text', durationMs: 650 }] }),
        responses: {
          200: jsonResponse(z.object({ ok: z.boolean() }), 'Accepted', { ok: true }),
          ...errorResponses(400, 401, 403, 429, 500),
        },
      },
    },
    '/{runId}/feedback': {
      parameters: [pathParameter('runId', RunInspectionIdSchema)],
      post: {
        operationId: 'rateRun', tags: ['Runs'], security: writeSecurity,
        summary: 'Set or replace feedback on an owned terminal Run',
        requestBody: jsonBody(FeedbackSchema, { rating: 'negative', reason: 'incomplete' }),
        responses: {
          200: jsonResponse(z.object({ ok: z.boolean() }), 'Saved', { ok: true }),
          ...errorResponses(400, 401, 403, 404, 429, 500),
        },
      },
    },
    '/{runId}/inspection/sample': {
      parameters: [pathParameter('runId', RunInspectionIdSchema)],
      get: {
        operationId: 'getRunEvaluationSample', tags: ['Runs'], security: readSecurity,
        summary: 'Export allowlisted evaluation evidence without content or identifiers',
        responses: {
          200: {
            ...jsonResponse(z.object({
              version: z.literal(1), status: z.string(), partial: z.boolean(),
              team: z.object({
                status: z.enum(['active', 'sealed', 'complete', 'partial', 'failed', 'cancelled']),
                tasks: z.number().int().nonnegative(), accepted: z.number().int().nonnegative(),
                abandoned: z.number().int().nonnegative(), attempts: z.number().int().nonnegative(),
                retries: z.number().int().nonnegative(), dependencies: z.number().int().nonnegative(),
                messages: z.number().int().nonnegative(), delivered: z.number().int().nonnegative(),
                acknowledged: z.number().int().nonnegative().optional(),
                artifactVersions: z.number().int().nonnegative().optional(),
                evidenceTasks: z.number().int().nonnegative().optional(),
                evidenceAccepted: z.number().int().nonnegative().optional(),
                reviewsAccepted: z.number().int().nonnegative().optional(),
                revisionRequests: z.number().int().nonnegative().optional(),
                tree: z.object({
                  partial: z.boolean(), inputTokens: z.number().optional(), outputTokens: z.number().optional(),
                  reportedCostMicroUnits: z.number().optional(),
                }),
              }).optional(),
              durationMs: z.number().optional(), inputTokens: z.number().optional(), outputTokens: z.number().optional(),
              reportedCostMicroUnits: z.number().optional(), compactions: z.number().optional(),
              tools: z.array(z.object({ tool: z.string(), status: z.string() })),
              approvals: z.array(z.string()), children: z.array(z.string()),
            }), 'Evaluation sample', { version: 1, status: 'completed', partial: false, tools: [], approvals: [], children: [] }),
            headers: { 'Cache-Control': { schema: { type: 'string', const: 'private, no-store' } } },
          },
          501: jsonResponse(HttpErrorSchema, 'Inspection service unavailable', { error: 'Run inspection is unavailable' }),
          ...errorResponses(400, 401, 403, 404, 429, 500),
        },
      },
    },
    '/{runId}/inspection': {
      parameters: [pathParameter('runId', RunInspectionIdSchema)],
      get: {
        operationId: 'getRunInspection',
        summary: 'Inspect retained execution metadata for an owned Run',
        description:
          'A private, non-cacheable snapshot. Includes up to the latest 100 records per category, ordered by creation time with current status. Usage sums only the reservations shown for this Run. Child Runs have separate usage. Omitted counters are unknown. A reservation does not prove a provider call completed. Missing and unowned Runs share the same 404. No OpenTelemetry deployment required.',
        tags: ['Runs'],
        security: readSecurity,
        responses: {
          200: {
            ...jsonResponse(RunInspectionSchema, 'Run metadata, activity timeline and usage', inspectionExample),
            headers: { 'Cache-Control': { schema: { type: 'string', const: 'private, no-store' } } },
          },
          ...errorResponses(401, 403, 429, 500),
          400: jsonResponse(HttpErrorSchema, 'Malformed Run identifier', { error: 'Invalid Run ID' }),
          404: jsonResponse(HttpErrorSchema, 'Run missing or inaccessible', { error: 'Run not found' }),
          501: jsonResponse(HttpErrorSchema, 'Inspection service unavailable', { error: 'Run inspection is unavailable' }),
        },
      },
    },
    '/{runId}/execution': {
      parameters: [idParameter],
      get: {
        operationId: 'getRunExecutionStatus',
        summary: 'Read durable execution settings and recovery state',
        description:
          'Returns counters and uncertain executing tool-call identifiers for an owned Run. settings is omitted when the execution snapshot has no resolved execution settings. A null limit disables that limit; an omitted deadlineAt means no absolute deadline was stored. recoveryRequired reports waiting_for_recovery; budgetRequired reports waiting_for_budget. policyRevision and optional sharedBudget expose captured limits, consumed usage plus outstanding reservations, and unresolved usage counters. Missing and unowned Runs share the same 404.',
        tags: ['Runs'],
        security: readSecurity,
        responses: {
          200: jsonResponse(RunExecutionStatusSchema, 'Execution settings, counters and recovery state', runExecutionStatusExample),
          ...errorResponses(401, 403, 429, 500),
          404: jsonResponse(HttpErrorSchema, 'Run missing or inaccessible', { error: 'Run not found' }),
          501: jsonResponse(HttpErrorSchema, 'The configured Run service does not support execution status', { error: 'Execution status is unavailable' }),
        },
      },
    },
    '/{runId}/execution/extend': {
      parameters: [idParameter],
      post: {
        operationId: 'extendRunExecutionPolicy', summary: 'Extend a paused Run execution policy',
        description: 'Owner-authorized extension while safely paused, with no active execution lease. An idempotency key and expectedRevision protect retries and concurrent edits. Only increases or removing a limit are accepted, subject to operator ceilings. This does not resume the Run; use resume afterward.',
        tags: ['Runs'], security: writeSecurity,
        requestBody: jsonBody(RunPolicyExtensionHttpRequestSchema, { idempotencyKey: 'extend-rounds-1', expectedRevision: 0, limits: { maxToolCallRounds: 200 } }),
        responses: {
          200: jsonResponse(RunPolicyRevisionSchema, 'Saved execution policy revision', { revision: 1, settings: { version: 1, durable: true, maxToolCallRounds: 200, maxDurationMs: null } }),
          ...errorResponses(401, 403, 429, 500),
          400: jsonResponse(HttpErrorSchema, 'Invalid execution policy extension', { code: 'invalid_request', error: 'Invalid execution policy extension' }),
          404: jsonResponse(RunResumeFailureSchema, 'Run missing or inaccessible', { code: 'run_not_found', message: 'Run not found.' }),
          409: jsonResponse(RunResumeFailureSchema, 'Run is busy, not paused, or revision/idempotency/limit conflicts', { code: 'run_policy_revision_conflict', message: 'Execution policy could not be extended. Refresh the Run and check the requested limits.' }),
          422: jsonResponse(RunResumeFailureSchema, 'Extension exceeds operator policy', { code: 'run_execution_policy_rejected', message: 'The extension exceeds the operator tool round ceiling.' }),
          501: jsonResponse(HttpErrorSchema, 'Configured service lacks policy extension', { error: 'Policy changes are unavailable' }),
          503: jsonResponse(RunResumeFailureSchema, 'Policy persistence unavailable', { message: 'Execution policy changes are unavailable.' }),
        },
      },
    },
    '/{runId}/budget/extend': {
      parameters: [idParameter],
      post: {
        operationId: 'extendRunSharedBudget', summary: 'Extend an active task shared usage budget',
        description: 'Owner-authorized extension of the active root budget shared with its children; queued and running tasks may be extended while cancellation is absent. expectedRevision and idempotencyKey fence concurrent or duplicate changes. Limits may only increase or become null (unlimited); deadlineAt is epoch milliseconds. Consumed usage and outstanding reservations are retained. Extending a paused Run does not resume it; resume explicitly after its budgets permit continuation.',
        tags: ['Runs'], security: writeSecurity,
        requestBody: jsonBody(SharedBudgetExtensionHttpRequestSchema, { idempotencyKey: 'extend-requests-1', expectedRevision: 0, limits: { maxRequests: 200 } }),
        responses: {
          200: jsonResponse(SharedExecutionBudgetSchema, 'Saved shared budget and usage', { rootRunId: 'run-1', revision: 1, legacyUsagePolicyUnknown: false, limits: { maxRequests: 200 }, modelRequestCount: 1, admissionCount: 0, reservedInputTokens: 100, reservedOutputTokens: 20, reservedCostMicroUnits: 0, unknownInputRequests: 0, unknownCostRequests: 0, unresolvedCostRequests: 0, estimatedCostMicroUnits: 0, estimatedCostRequests: 0 }),
          ...errorResponses(401, 403, 429, 500),
          400: jsonResponse(HttpErrorSchema, 'Invalid shared budget extension', { code: 'invalid_request', error: 'Invalid shared budget extension' }),
          404: jsonResponse(RunResumeFailureSchema, 'Budget missing or inaccessible', { code: 'subagent_not_found', message: 'Shared budget could not be extended. Refresh the budget and check the requested limits.' }),
          409: jsonResponse(RunResumeFailureSchema, 'Task is closed or cancelling, or revision/idempotency/limit conflicts', { code: 'subagent_budget_revision_conflict', message: 'Shared budget could not be extended. Refresh the budget and check the requested limits.' }),
          501: jsonResponse(HttpErrorSchema, 'Configured service lacks budget extension', { error: 'Budget changes are unavailable' }),
          503: jsonResponse(RunResumeFailureSchema, 'Shared budget persistence unavailable', { message: 'Shared budget changes are unavailable.' }),
        },
      },
    },
    '/{runId}/companion/decisions': {
      parameters: [idParameter],
      post: {
        operationId: 'decideRunCompanion',
        summary: 'Direct one optional companion reaction for an owned Run',
        description:
          'Requires an authenticated Run and conversation owner. Uses the configured voiceMedia.companionModel and may incur model usage. No voice session is needed. '
          + 'Send either an activity label with no text or dialogue=true for an interactive chat Run. Activity labels are presentation hints only. '
          + 'Terminal events must match the saved Run outcome. Decisions cannot change a Run or authorize work. '
          + 'Dialogue uses up to the last 480 UTF-16 units of the triggering user text. It excludes attachments, other messages and text flagged by the sensitive-content filter. '
          + 'Only dialogue accepts personalize=true for eligible preferences and identity traits. The optional previous pose excludes its sequence.',
        tags: ['Runs'],
        security: writeSecurity,
        requestBody: jsonBody(RunCompanionRequestSchema, { activity: 'researching', style: 'balanced' }),
        responses: {
          ...errorResponses(400, 401, 403, 500),
          200: {
            ...jsonResponse(VoiceCompanionDirectionSchema, 'One main pose, optionally with a lead, bridge and settle.', {
              gesture: 'lookUp', face: 'Focused', mood: 'engaged', delivery: 'light', style: 'balanced',
            }),
            headers: { 'Cache-Control': { schema: { type: 'string', const: 'no-store' } } },
          },
          404: jsonResponse(HttpErrorSchema, 'Run or conversation missing or inaccessible', { error: 'Run not found.' }),
          409: jsonResponse(HttpErrorSchema, 'Ineligible trigger or stale activity', { error: 'This Run has no eligible chat message.' }),
          415: jsonResponse(HttpErrorSchema, 'JSON required', { error: 'Expected a JSON request.' }),
          422: jsonResponse(HttpErrorSchema, 'Invalid or mixed inputs', { error: 'Invalid run companion context.' }),
          429: jsonResponse(HttpErrorSchema, 'Shared voice and Run decision limit reached', { error: 'Companion is busy. Please wait before trying again.' }),
          503: jsonResponse(HttpErrorSchema, 'Model unavailable or returned an invalid direction', { error: 'Run companion unavailable.' }),
        },
      },
    },
    '/{runId}/resume': {
      parameters: [idParameter],
      post: {
        operationId: 'resumeInterruptedRun',
        summary: 'Resume an interrupted durable Run',
        description:
          'Queues an owned running Run that is waiting_for_recovery or waiting_for_budget after an authorized policy extension. No request body is required or read: original execution settings, consumed rounds and absolute deadline remain in force. Pending approvals and uncertain tool actions must be reconciled before resume; safe workspace actions may be reconciled by the service. A 409 identifies a nonpending recovery, unavailable durable continuation, unresolved action/approval, elapsed deadline, exhausted round/shared budget, unknown legacy usage policy or concurrent state change. Application failures use code/message, whereas authentication and middleware errors use error.',
        tags: ['Runs'],
        security: writeSecurity,
        responses: {
          202: jsonResponse(RunResumeReceiptSchema, 'Recovery accepted and queued', { runId: 'run-1', status: 'queued' }),
          ...errorResponses(401, 403, 429, 500),
          404: jsonResponse(RunResumeFailureSchema, 'Run missing or inaccessible', { code: 'run_not_found', message: 'Run not found.' }),
          409: {
            description: 'Run cannot safely resume in its current state',
            content: { 'application/json': { schema: RunResumeFailureSchema, examples: runResumeConflictExamples } },
          },
          501: jsonResponse(HttpErrorSchema, 'The configured Run service does not support recovery', { error: 'Run recovery is unavailable' }),
        },
      },
    },
    '/{runId}/events': {
      parameters: [idParameter],
      get: {
        operationId: 'streamRunEvents',
        summary: 'Replay and subscribe to Run events',
        tags: ['Runs'],
        security: readSecurity,
        description:
          'SSE frames use id: sequence, event: event type, and data: JSON-encoded event payload (the RunEvent envelope is not sent). A finite after query takes precedence over a finite Last-Event-ID header; malformed values are ignored. The selected finite cursor is rounded down and clamped to zero because event sequences are positive integers. Persisted and live events replay in sequence, then live delivery continues. Initial retry is 3000 ms; comment heartbeats occur every 15 seconds. The connection closes after run.completed, run.cancelled, run.failed or error. run.created/run.cancel_requested data contains runId; run.completed adds resultMessageId and may include the saved canonical message (CoreDeliveredMessage), with optional webSources matching result, history and recovery. run.cancelled may add resultMessageId; run.failed contains runId, error, code, retryable and optional resultMessageId. The nonterminal run.recovery_required event uses CoreRunRecoveryRequiredEvent: runId, code, sanitized error and retryable:false; it parks a durable Run in running/waiting_for_recovery and keeps the SSE connection open. run.waiting_for_budget uses CoreRunBudgetRequiredEvent with the same payload fields, parks running/waiting_for_budget without closing the stream, and requires an authorized extension followed by explicit resume. Nonterminal subagent.team.updated carries {revision}. Reload the plan and read events from the last board sequence. Nonterminal subagent.created and subagent.updated carry {subagent}; subagent.progress carries {subagentId, report}, with the report retaining childRunId and parentRunId attribution. Explicit parent updates use message.intermediate.delta with a subagent_update_ contentItemId and text/delta; worker reports do not become parent answer text. Message/tool/approval/voice events retain their event-specific JSON payloads, including provider extension events. Media references are resolved for delivery. If a lower sequence is missing, the stream closes without advancing the cursor; clients recover saved state and reconnect rather than skipping unseen events.',
        parameters: [
          queryParameter(
            'after',
            z.number(),
            'Replay events strictly after this finite sequence cursor; defaults to zero',
          ),
          z
            .string()
            .optional()
            .meta({
              param: {
                name: 'Last-Event-ID',
                in: 'header',
                required: false,
                description: 'Finite numeric sequence used if after is absent or nonfinite',
              },
            }),
        ],
        responses: {
          200: {
            description: 'Server-sent event stream with replay, comment heartbeats and terminal-event closure',
            headers: {
              'Cache-Control': { schema: { type: 'string', const: 'no-cache, no-transform' } },
              Connection: { schema: { type: 'string', const: 'keep-alive' } },
              'X-Accel-Buffering': { schema: { type: 'string', const: 'no' } },
            },
            content: {
              'text/event-stream': {
                'x-sse-event-schemas': {
                  'run.recovery_required': { $ref: '#/components/schemas/CoreRunRecoveryRequiredEvent' },
                  'run.completed': { $ref: '#/components/schemas/CoreRunCompletedEvent' },
                  'run.waiting_for_budget': { $ref: '#/components/schemas/CoreRunBudgetRequiredEvent' },
                  'subagent.team.updated': { $ref: '#/components/schemas/CoreTeamUpdateEvent' },
                  'subagent.created': { $ref: '#/components/schemas/CoreSubagentStateEvent' },
                  'subagent.updated': { $ref: '#/components/schemas/CoreSubagentStateEvent' },
                  'subagent.progress': { $ref: '#/components/schemas/CoreSubagentProgressEvent' },
                },
                schema: z
                  .string()
                  .describe('UTF-8 SSE frames separated by a blank line; data is the event payload JSON.'),
                examples: {
                  completed: { value: streamExample },
                  webCompleted: { value: `id: 2\nevent: run.completed\ndata: ${JSON.stringify({ runId: 'run-1', resultMessageId: savedWebMessageExample.id, message: savedWebMessageExample })}\n\n` },
                  recoveryRequired: { value: recoveryStreamExample },
                  budgetRequired: { value: budgetPauseStreamExample },
                  subagentProgress: { value: progressStreamExample },
                },
              },
            },
          },
          ...errors,
        },
      },
    },
    '/{runId}/result': {
      parameters: [idParameter],
      get: {
        operationId: 'getRunResult',
        summary: 'Read a Run result or terminal failure',
        description:
          'Returns 404 while no result message or terminal failure is available. Failed/cancelled Runs can return status and error fields without a message.',
        tags: ['Runs'],
        security: readSecurity,
        responses: {
          200: jsonResponse(RunResultSchema, 'Result message with delivery-ready media, or terminal failure', {
            runId: 'run-1',
            status: 'completed',
            message: savedWebMessageExample,
          }),
          ...errors,
        },
      },
    },
    '/{runId}/cancel': {
      parameters: [idParameter],
      post: {
        operationId: 'cancelRun',
        summary: 'Request cancellation of an owned Run',
        tags: ['Runs'],
        security: writeSecurity,
        responses: {
          200: jsonResponse(RunCancellationSchema, 'Cancellation state', { runId: 'run-1', status: 'cancelling' }),
          ...errors,
        },
      },
    },
    '/{runId}/approvals/{approvalRequestId}/approve': {
      parameters: [idParameter, pathParameter('approvalRequestId')],
      post: {
        operationId: 'approveRunToolCalls',
        summary: 'Approve pending tool calls',
        tags: ['Runs'],
        security: writeSecurity,
        responses: {
          202: jsonResponse(z.object({ status: z.literal('approved') }), 'Approval accepted', { status: 'approved' }),
          ...errors,
        },
      },
    },
    '/{runId}/approvals/{approvalRequestId}/reject': {
      parameters: [idParameter, pathParameter('approvalRequestId')],
      post: {
        operationId: 'rejectRunToolCalls',
        summary: 'Reject pending tool calls',
        tags: ['Runs'],
        security: writeSecurity,
        responses: {
          202: jsonResponse(z.object({ status: z.literal('rejected') }), 'Rejection accepted', { status: 'rejected' }),
          ...errors,
        },
      },
    },
  },
};
