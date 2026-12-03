import { z } from 'zod';
import type { ZodOpenApiOperationObject } from 'zod-openapi';
import type { HttpApiContract } from '../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../shared/http/openapi/contractHelpers.js';
import { withHttpExamples } from '../../../../../shared/http/openapi/contractExamples.js';
import { realtimeMediaRequestExamples, realtimeMediaSuccessExamples } from './RealtimeMediaHttpExamples.js';
import { REALTIME_MEDIA_RECORDING_STATES, REALTIME_MEDIA_SESSION_STATES } from '../../../domain/entities/RealtimeMedia.js';
import { AnalysisSchema, CreateSessionSchema, RecordingSchema } from '../RealtimeMediaRequestSchemas.js';

const time = z.iso.datetime({ offset: true });
const failureCode = z.string().nullable().optional();
export const realtimeMediaSession = z
  .object({
    id: z.string(),
    userId: z.string(),
    deviceId: z.string(),
    sourceId: z.string(),
    profileId: z.string(),
    transport: z.enum(['local_agent_websocket', 'mqtt']),
    state: z.enum(REALTIME_MEDIA_SESSION_STATES),
    revision: z.number(),
    provider: z.literal('livekit'),
    leaseExpiresAt: time,
    maximumEndsAt: time,
    failureCode,
    createdAt: time,
    updatedAt: time,
  })
  .meta({ id: 'RealtimeMediaSession' });
export const realtimeMediaRecording = z
  .object({
    id: z.string(),
    userId: z.string(),
    sessionId: z.string(),
    state: z.enum(REALTIME_MEDIA_RECORDING_STATES),
    revision: z.number(),
    mediaId: z.string().nullable().optional(),
    interrupted: z.boolean(),
    expiresAt: time,
    failureCode,
    createdAt: time,
    updatedAt: time,
  })
  .meta({ id: 'RealtimeMediaRecording' });
export const realtimeMediaAnalysis = z
  .object({
    id: z.string(),
    userId: z.string(),
    sessionId: z.string(),
    state: z.enum(['queued', 'sampling', 'running', 'completed', 'failed', 'canceled']),
    prompt: z.string(),
    frameCount: z.number(),
    retainEvidence: z.boolean(),
    conversationId: z.string().nullable().optional(),
    runId: z.string().nullable().optional(),
    failureCode,
    createdAt: time,
    updatedAt: time,
  })
  .meta({ id: 'RealtimeMediaAnalysis' });
const operation = (
  operationId: string,
  summary: string,
  schema: z.ZodType,
  extra: Partial<ZodOpenApiOperationObject> = {},
): ZodOpenApiOperationObject =>
  withHttpExamples(
    {
      operationId,
      summary,
      tags: ['Realtime media'],
      security: readSecurity,
      responses: {
        200: jsonResponse(schema, 'Successful response.'),
        ...errorResponses(400, 401, 403, 404, 409, 429, 500, 503),
      },
      ...extra,
    },
    realtimeMediaSuccessExamples[operationId],
    realtimeMediaRequestExamples[operationId],
  );
const created = (schema: z.ZodType) => ({
  201: jsonResponse(schema, 'Created.'),
  ...errorResponses(400, 401, 403, 404, 409, 429, 500, 503),
});
const id = [pathParameter('id')];
const limit = queryParameter('limit', z.number().int().min(1).max(100).default(50));

export const realtimeMediaHttpContract: HttpApiContract = {
  router: 'RealtimeMediaRouter',
  tags: [
    {
      name: 'Realtime media',
      description:
        'Owned connected-device streams, viewer grants, recordings and analysis. LiveKit media and WebSocket protocols are external to this HTTP document.',
    },
  ],
  paths: {
    '/livekit/webhook': {
      post: operation(
        'acceptLivekitWebhook',
        'Accept a signed LiveKit webhook',
        z.object({ accepted: z.literal(true) }),
        {
          security: [{ livekitSignature: [] }],
          description:
            'Authorization contains the LiveKit JWT signature. Verification uses the exact UTF-8 request body, including whitespace. This endpoint does not use account-session authentication or account CSRF.',
          requestBody: {
            required: true,
            content: {
              'application/webhook+json': {
                schema: z.record(z.string(), z.json()),
                example: { id: 'event-example', event: 'room_finished' },
              },
              'application/json': {
                schema: z.record(z.string(), z.json()),
                example: { id: 'event-example', event: 'room_finished' },
              },
            },
          },
          responses: {
            200: jsonResponse(z.object({ accepted: z.literal(true) }), 'Webhook accepted.'),
            ...errorResponses(400, 401, 403, 500, 503),
          },
        },
      ),
    },
    '/capabilities': {
      get: operation(
        'getRealtimeMediaCapabilities',
        'Get connected-device media capabilities',
        z.object({
          enabled: z.boolean(),
          ready: z.boolean(),
          provider: z.literal('livekit'),
          visionEnabled: z.boolean(),
          reason: z.string().optional(),
        }),
      ),
    },
    '/sessions': {
      get: operation(
        'listRealtimeMediaSessions',
        'List owned media sessions',
        z.object({ sessions: z.array(realtimeMediaSession) }),
        { parameters: [limit] },
      ),
      post: operation('createRealtimeMediaSession', 'Create a device media session', realtimeMediaSession, {
        security: writeSecurity,
        requestBody: jsonBody(CreateSessionSchema, {
          deviceId: '8e87dcbc-c9d7-4d82-9d82-a58360108ab3',
          sourceId: 'camera',
          profileId: '720p15',
          idempotencyKey: 'example-session-key',
        }),
        responses: created(realtimeMediaSession),
      }),
    },
    '/sessions/{id}': {
      get: operation('getRealtimeMediaSession', 'Get an owned media session', realtimeMediaSession, { parameters: id }),
    },
    '/sessions/{id}/stop': {
      post: operation('stopRealtimeMediaSession', 'Stop a media session', realtimeMediaSession, {
        parameters: id,
        security: writeSecurity,
      }),
    },
    '/sessions/{id}/viewer-grants': {
      post: operation('createRealtimeMediaViewerGrant', 'Create a short-lived viewer grant', z.object({}), {
        parameters: id,
        security: writeSecurity,
        responses: created(z.object({ websocketUrl: z.string(), token: z.string(), expiresAt: time })),
      }),
    },
    '/sessions/{id}/recordings': {
      get: operation(
        'listRealtimeMediaRecordings',
        'List session recordings',
        z.object({ recordings: z.array(realtimeMediaRecording) }),
        { parameters: [...id, limit] },
      ),
      post: operation('startRealtimeMediaRecording', 'Start recording a media session', realtimeMediaRecording, {
        parameters: id,
        security: writeSecurity,
        requestBody: { ...jsonBody(RecordingSchema), required: false },
        responses: created(realtimeMediaRecording),
      }),
    },
    '/sessions/{id}/snapshots': {
      post: operation('captureRealtimeMediaSnapshot', 'Capture a still frame', z.object({}), {
        parameters: id,
        security: writeSecurity,
        responses: created(
          z.object({
            mediaId: z.string(),
            mimeType: z.string(),
            fileSize: z.number(),
            width: z.number(),
            height: z.number(),
          }),
        ),
      }),
    },
    '/recordings/{id}/stop': {
      post: operation('stopRealtimeMediaRecording', 'Stop a recording', realtimeMediaRecording, {
        parameters: id,
        security: writeSecurity,
      }),
    },
    '/recordings/{id}': {
      get: operation('getRealtimeMediaRecording', 'Get an owned recording', realtimeMediaRecording, { parameters: id }),
    },
    '/sessions/{id}/analyses': {
      get: operation(
        'listRealtimeMediaAnalyses',
        'List session analyses',
        z.object({ analyses: z.array(realtimeMediaAnalysis) }),
        { parameters: [...id, limit] },
      ),
      post: operation('analyzeRealtimeMediaSession', 'Request visual analysis', realtimeMediaAnalysis, {
        parameters: id,
        security: writeSecurity,
        requestBody: jsonBody(AnalysisSchema, {
          prompt: 'Describe the activity.',
          frameCount: 1,
          retainEvidence: false,
        }),
        responses: {
          202: jsonResponse(realtimeMediaAnalysis, 'Analysis queued.'),
          ...errorResponses(400, 401, 403, 404, 409, 429, 500, 503),
        },
      }),
    },
    '/analyses/{id}': {
      get: operation('getRealtimeMediaAnalysis', 'Get an owned analysis', realtimeMediaAnalysis, { parameters: id }),
    },
  },
};
