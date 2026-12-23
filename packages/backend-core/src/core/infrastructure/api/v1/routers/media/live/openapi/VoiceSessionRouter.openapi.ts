import { z } from 'zod';
import {
  VoiceCompanionDirectionSchema,
  VoiceCompanionRequestSchema,
  VoiceRequestCancelRequestSchema,
  VoiceRequestClarificationRequestSchema,
  VoiceSessionListRequestSchema,
  VoiceTaskClarificationRequestSchema,
} from '../../../../requests/voice/VoiceSessionHttpRequestSchemas.js';
import type { HttpApiContract } from '../../../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  binaryContent,
  downloadHeaders,
  errorResponses,
  httpError,
  jsonBody,
  jsonResponse,
  mediaOperation,
  pathParameters,
  queryParameter,
  userWriteSecurity,
} from '../../shared/openapi/MediaHttpSchemas.js';
import {
  pendingVoiceRequest,
  voiceModel,
  voiceRecording,
  voiceReplay,
  voiceSession,
  voiceSummary,
  voiceTranscriptEntry,
} from './VoiceSessionHttpSchemas.js';

const noStoreHeaders = { 'Cache-Control': { schema: { type: 'string' as const, const: 'no-store' } } };
const companionError = (error: string) => ({
  description: error,
  headers: noStoreHeaders,
  content: { 'application/json': { schema: z.object({ error: z.string() }), example: { error } } },
});

const commandResponses = {
  202: jsonResponse(
    z.object({ status: z.literal('accepted'), request: pendingVoiceRequest }),
    'Request command accepted.',
  ),
  ...errorResponses([401, 403, 404, 422, 500]),
  409: jsonResponse(
    httpError.extend({ current: pendingVoiceRequest }),
    'Request changed; review the current request and revision.',
  ),
};

export const voiceSessionHttpContract: HttpApiContract = {
  router: 'VoiceSessionRouter',
  tags: [
    {
      name: 'Voice sessions',
      description:
        'Durable voice-session history, recordings and request controls. Realtime session commands use the separate WebSocket protocol.',
    },
  ],
  paths: {
    '/models': {
      get: mediaOperation('listVoiceModels', 'List live voice models', {
        tags: ['Voice sessions'],
        responses: {
          200: jsonResponse(z.object({ protocolVersions: z.array(z.literal(1)), models: z.array(voiceModel) })),
          ...errorResponses([401, 403, 500]),
        },
      }),
    },
    '/sessions': {
      get: mediaOperation('listVoiceSessions', 'List voice calls for a conversation', {
        tags: ['Voice sessions'],
        parameters: [
          queryParameter('conversationId', VoiceSessionListRequestSchema.shape.conversationId, undefined, true),
          queryParameter('pendingOnly', VoiceSessionListRequestSchema.shape.pendingOnly.unwrap(), 'Only calls with unresolved questions.'),
          queryParameter('before', VoiceSessionListRequestSchema.shape.before.unwrap(), 'Session cursor; pages contain at most 25 calls.'),
        ],
        responses: {
          200: jsonResponse(z.object({ sessions: z.array(voiceSummary), nextCursor: z.string().optional() })),
          ...errorResponses([401, 403, 404, 422, 500]),
        },
      }),
    },
    '/sessions/{sessionId}': {
      get: mediaOperation('getVoiceSession', 'Recover a voice session', {
        tags: ['Voice sessions'],
        parameters: pathParameters('sessionId'),
        responses: {
          200: jsonResponse(
            z.object({
              session: voiceSession,
              entries: z.array(voiceTranscriptEntry),
              recordings: z.array(voiceRecording),
              tasks: z.array(
                z
                  .object({ taskId: z.string(), runId: z.string(), status: z.string(), contextRevision: z.number() })
                  .loose(),
              ),
              pendingRequests: z.array(pendingVoiceRequest),
              receipts: z.array(z.object({
                resourceId: z.string().regex(/^[A-Za-z\d_-][A-Za-z\d_.:-]{0,95}$/),
                revision: z.number().int().positive(),
                confirmation: z.string().min(1).max(240),
              })).describe('Latest saved receipt per resource from this session’s authorized Runs. Restores the display after reconnect.'),
            }),
          ),
          ...errorResponses([401, 403, 404, 500]),
        },
      }),
    },
    '/sessions/{sessionId}/recordings': {
      get: mediaOperation('getVoiceRecordings', 'Read voice recording segments', {
        tags: ['Voice sessions'],
        parameters: pathParameters('sessionId'),
        responses: {
          200: jsonResponse(z.object({ status: z.string(), recordings: z.array(voiceRecording) })),
          ...errorResponses([401, 403, 404, 500]),
        },
      }),
    },
    '/sessions/{sessionId}/entries/{entryId}/replay': {
      get: mediaOperation('getVoiceEntryReplay', 'Get assistant-caption audio replay', {
        tags: ['Voice sessions'],
        parameters: pathParameters('sessionId', 'entryId'),
        responses: { 200: jsonResponse(voiceReplay), ...errorResponses([401, 403, 404, 500]) },
      }),
    },
    '/sessions/{sessionId}/recordings/export': {
      get: mediaOperation('exportVoiceRecordings', 'Export voice recordings as ZIP', {
        tags: ['Voice sessions'],
        parameters: [
          ...pathParameters('sessionId'),
          queryParameter('kind', z.enum(['full_call', 'assistant']).default('full_call')),
        ],
        description:
          'Streams a ZIP with an attachment filename. The export is cancelled on disconnect or after 15 minutes; failure after headers terminates the stream. Exports are limited to 10,000 segments, 4 MiB of manifest metadata, one active export per user and four active exports per process.',
        responses: {
          200: { description: 'ZIP archive.', content: binaryContent('application/zip'), headers: downloadHeaders },
          ...errorResponses([401, 403, 404, 409, 413, 422, 429, 503]),
        },
      }),
    },
    '/sessions/{sessionId}/companion-direction': {
      post: mediaOperation('decideVoiceCompanion', 'Direct a companion reaction during a live voice call', {
        tags: ['Voice sessions'],
        security: userWriteSecurity,
        parameters: pathParameters('sessionId'),
        description:
          'The caller must own an active session with an unexpired lease. Supply one to four recent captions including a user line, optionally requesting eligible scoped preferences and identity traits. For task reactions send an activity label with an empty lines array. This never acts on a task. The configured model processes this context and may incur provider usage. Disconnecting cancels inference. Each API process permits eight simultaneous decisions, one per caller, at least 400 ms apart and at most 30 per caller per minute.',
        requestBody: jsonBody(VoiceCompanionRequestSchema, {
          lines: [{ speaker: 'user', text: 'Should we walk or take the train?' }],
          previous: { gesture: 'rest', face: 'Neutral', mood: 'steady' },
          recent: [{ gesture: 'listen', face: 'Attentive' }],
          style: 'balanced',
        }),
        responses: {
          200: { ...jsonResponse(VoiceCompanionDirectionSchema, 'Main pose with optional lead and bridge before it, and a quiet settle after speech.'), headers: noStoreHeaders },
          ...errorResponses([401, 403]),
          404: companionError('Voice session not found.'),
          409: companionError('An active voice call is required.'),
          415: companionError('Expected a JSON request.'),
          422: companionError('Invalid voice companion context.'),
          429: companionError('Voice companion is busy. Please wait before trying again.'),
          500: companionError('Voice companion unavailable.'),
          503: companionError('Voice companion unavailable.'),
        },
      }),
    },
    '/sessions/{sessionId}/images': {
      post: mediaOperation('uploadVoiceImage', 'Share an image with a connected voice call', {
        tags: ['Voice sessions'],
        security: userWriteSecurity,
        parameters: pathParameters('sessionId'),
        requestBody: jsonBody(z.object({ dataUrl: z.string() }), { dataUrl: 'data:image/png;base64,...' }),
        responses: {
          201: jsonResponse(z.object({ mediaId: z.string() })),
          ...errorResponses([400, 401, 403, 404, 409, 413, 415, 422, 500]),
        },
      }),
    },
    '/sessions/{sessionId}/tasks/{taskId}/clarifications': {
      post: mediaOperation('answerVoiceTaskClarification', 'Answer a voice task clarification', {
        tags: ['Voice sessions'],
        security: userWriteSecurity,
        parameters: pathParameters('sessionId', 'taskId'),
        requestBody: jsonBody(VoiceTaskClarificationRequestSchema, {
          holdId: 'question-example', commandId: 'answer-example', text: 'Continue with the approved scope.',
        }),
        responses: {
          202: jsonResponse(z.object({ status: z.literal('accepted') })),
          ...errorResponses([401, 403, 404, 409, 422, 500]),
        },
      }),
    },
    '/sessions/{sessionId}/requests/{requestId}/clarifications': {
      post: mediaOperation('answerVoiceRequestClarification', 'Answer a pending voice request', {
        tags: ['Voice sessions'],
        security: userWriteSecurity,
        parameters: pathParameters('sessionId', 'requestId'),
        requestBody: jsonBody(VoiceRequestClarificationRequestSchema, {
          commandId: 'answer-example', expectedRevision: 1, questionId: 'question-example', text: 'Use the current specification.',
        }),
        responses: commandResponses,
      }),
    },
    '/sessions/{sessionId}/requests/{requestId}/cancel': {
      post: mediaOperation('cancelVoiceRequest', 'Cancel a pending voice request', {
        tags: ['Voice sessions'],
        security: userWriteSecurity,
        parameters: pathParameters('sessionId', 'requestId'),
        requestBody: jsonBody(VoiceRequestCancelRequestSchema, { commandId: 'cancel-example', expectedRevision: 1 }),
        responses: commandResponses,
      }),
    },
  },
};
