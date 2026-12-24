import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  HttpErrorSchema,
  jsonBody,
  jsonResponse,
  pathParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../../shared/http/openapi/contractHelpers.js';
import {
  CreateLocalAgentSessionRequestSchema,
  VerifyLocalAgentSessionRequestSchema,
} from '../../../requests/sessions/VerifyLocalAgentSessionRequestSchema.js';
import { DateTimeSchema, MessageResponseSchema, ValidationErrorSchema } from '../../../openapi/coreSchemas.js';
import { describeTrimmedNonblankText } from '../../../../../../../shared/http/openapi/normalizedTextHttpSchema.js';

const primitive = z.union([z.string(), z.number(), z.boolean()]);
const parameterDescriptor = z.object({
  name: z.string(),
  label: z.string(),
  type: z.enum(['string', 'number', 'integer', 'boolean', 'enum']),
  required: z.boolean().optional(),
  description: z.string().optional(),
  defaultValue: primitive.optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  unit: z.string().optional(),
  options: z.array(z.object({ label: z.string(), value: primitive })).optional(),
  advanced: z.boolean().optional(),
});
export const LocalAgentMetadataSchema = z
  .object({
    deviceName: z.string().optional(),
    deviceKind: z.string().optional(),
    identityMode: z.enum(['standalone', 'bridged', 'subdevice']).optional(),
    transport: z.enum(['local_agent_websocket', 'usb_serial_bridge', 'embedded_http']).optional(),
    physicalLink: z.string().nullable().optional(),
    parentDeviceId: z.string().nullable().optional(),
    gatewayDeviceId: z.string().nullable().optional(),
    components: z
      .array(
        z.object({
          id: z.string(),
          type: z.string(),
          label: z.string().optional(),
          role: z.string().optional(),
          connection: z.string().optional(),
          status: z.enum(['online', 'degraded', 'offline', 'unknown']),
          lastSeenAt: z.string().optional(),
          details: z.record(z.string(), primitive.nullable()).optional(),
        }),
      )
      .optional(),
    platform: z.string().optional(),
    allowedRoots: z.array(z.string()).optional(),
    workingDirectory: z.string().optional(),
    permissions: z
      .object({
        read: z.boolean().optional(),
        write: z.boolean().optional(),
        shell: z.boolean().optional(),
        gui: z.boolean().optional(),
      })
      .optional(),
    runtime: z
      .object({
        name: z.literal('linux'),
        instance: z.string(),
        profile: z.string().optional(),
        executionIdentity: z.enum(['desktop_user', 'dedicated_user', 'privileged']),
        effectiveUserClass: z.enum(['non_root', 'root']),
        displayBackend: z.enum(['x11', 'wayland', 'headless']),
      })
      .optional(),
    deviceId: z.string().optional(),
    client: z.object({ kind: z.string().optional(), version: z.string().optional() }).optional(),
    supportedActions: z.array(z.string()).optional(),
    actionDescriptors: z
      .array(
        z.object({
          action: z.string(),
          capability: z.string(),
          capabilityLabel: z.string(),
          label: z.string(),
          kind: z.enum(['sensor', 'actuator']),
          parameters: z.array(parameterDescriptor).optional(),
        }),
      )
      .optional(),
    actionAvailability: z
      .array(
        z.object({
          action: z.string(),
          status: z.enum(['available', 'unavailable', 'degraded']),
          componentId: z.string().optional(),
          reason: z.string().optional(),
          updatedAt: z.string(),
        }),
      )
      .optional(),
    supportedEvents: z.array(z.string()).optional(),
    eventDescriptors: z
      .array(
        z.object({
          event: z.string(),
          capability: z.string(),
          capabilityLabel: z.string(),
          label: z.string(),
          delivery: z
            .object({
              mode: z.enum(['best_effort', 'latest_state', 'durable_event']),
              maximumAgeMs: z.number().optional(),
            })
            .optional(),
        }),
      )
      .optional(),
    realtimeMediaSources: z
      .array(
        z.object({
          sourceId: z.string(),
          label: z.string().optional(),
          kinds: z.array(z.enum(['video', 'audio'])),
          publisherModes: z.array(z.literal('whip')),
          interactive: z.boolean().optional(),
          profiles: z.array(
            z.object({
              id: z.string(),
              kind: z.enum(['video', 'audio']),
              codec: z.enum(['h264', 'opus']),
              width: z.number().optional(),
              height: z.number().optional(),
              framesPerSecond: z.number().optional(),
              bitrateBps: z.number().optional(),
              sampleRate: z.number().optional(),
              channels: z.number().optional(),
            }),
          ),
        }),
      )
      .optional(),
  })
  .meta({ id: 'CoreLocalAgentMetadata' });
export const LocalAgentSessionSchema = z
  .object({
    sessionId: z.string(),
    deviceId: z.string().optional(),
    connectionId: z.string().optional(),
    conversationId: z.string().optional(),
    label: z.string().optional(),
    status: z.enum(['pending', 'connecting', 'connected', 'disconnected']),
    createdAt: DateTimeSchema,
    updatedAt: DateTimeSchema,
    expiresAt: DateTimeSchema,
    connectedAt: DateTimeSchema.optional(),
    disconnectedAt: DateTimeSchema.optional(),
    metadata: LocalAgentMetadataSchema.optional(),
  })
  .meta({ id: 'CoreLocalAgentSession' });
export const LocalAgentTokenSchema = z.object({
  type: z.literal('bearer'),
  access_token: z.string(),
  expires_in: z.literal(600),
  socket_renewal: z.boolean().optional(),
});
const errors = Object.fromEntries(
  [400, 401, 403, 404, 429, 500].map((status) => [
    status,
    jsonResponse(
      z.union([HttpErrorSchema, MessageResponseSchema, ValidationErrorSchema]),
      'Session validation, authorization or lookup failure',
    ),
  ]),
);
const example = {
  sessionId: 'session-1',
  label: 'Development laptop',
  status: 'pending',
  createdAt: '2026-10-23T12:00:00.000Z',
  updatedAt: '2026-10-23T12:00:00.000Z',
  expiresAt: '2026-10-23T12:30:00.000Z',
};
const idParameter = pathParameter('sessionId');

export const sessionsContract: HttpApiContract = {
  router: 'SessionsRouter',
  tags: [
    {
      name: 'Local agent sessions',
      description: 'Local-agent connection lifecycle and short-lived connection credentials.',
    },
  ],
  components: {
    schemas: { CoreLocalAgentSession: LocalAgentSessionSchema, CoreLocalAgentMetadata: LocalAgentMetadataSchema },
  },
  paths: {
    '/local-agent': {
      post: {
        operationId: 'createLocalAgentSession',
        summary: 'Create a local-agent session',
        description:
          'User/API-key authentication or a Bearer gdk_ device key is accepted. Device authentication binds the session to the credential’s device. The request body is optional; omission uses the default session options.',
        tags: ['Local agent sessions'],
        security: [...writeSecurity, { deviceBearerAuth: [] }],
        requestBody: { ...jsonBody(CreateLocalAgentSessionRequestSchema.extend({
          label: describeTrimmedNonblankText(CreateLocalAgentSessionRequestSchema.shape.label, 120),
          conversationId: describeTrimmedNonblankText(CreateLocalAgentSessionRequestSchema.shape.conversationId),
        }), {
          label: 'Development laptop',
          expiresInMinutes: 30,
        }), required: false },
        responses: {
          201: jsonResponse(LocalAgentSessionSchema, 'Session view without owner userId', example),
          ...errors,
        },
      },
      get: {
        operationId: 'listLocalAgentSessions',
        summary: 'List the user’s local-agent sessions',
        tags: ['Local agent sessions'],
        security: readSecurity,
        responses: {
          200: jsonResponse(z.object({ sessions: z.array(LocalAgentSessionSchema) }), 'Session views', {
            sessions: [example],
          }),
          ...errors,
        },
      },
    },
    '/local-agent/{sessionId}': {
      parameters: [idParameter],
      get: {
        operationId: 'getLocalAgentSession',
        summary: 'Get an owned local-agent session',
        tags: ['Local agent sessions'],
        security: readSecurity,
        responses: { 200: jsonResponse(LocalAgentSessionSchema, 'Session view', example), ...errors },
      },
      delete: {
        operationId: 'deleteLocalAgentSession',
        summary: 'Delete an owned local-agent session',
        tags: ['Local agent sessions'],
        security: writeSecurity,
        responses: { 204: { description: 'Session deleted; empty body' }, ...errors },
      },
    },
    '/local-agent/{sessionId}/disconnect': {
      parameters: [idParameter],
      post: {
        operationId: 'disconnectLocalAgentSession',
        summary: 'Disconnect an owned local agent',
        tags: ['Local agent sessions'],
        security: writeSecurity,
        responses: {
          200: jsonResponse(LocalAgentSessionSchema, 'Disconnected session view', {
            ...example,
            status: 'disconnected',
            disconnectedAt: '2026-10-23T12:10:00.000Z',
          }),
          ...errors,
        },
      },
    },
    '/local-agent/verify': {
      post: {
        operationId: 'verifyLocalAgentSession',
        summary: 'Issue a short-lived local-agent connection token',
        description:
          'Validates session ownership and, for a gdk_ key, the bound device. Token audience is gaia.local_agent, scope is local_agent.connect, and expiry is 600 seconds. This connection credential is not an API access token.',
        tags: ['Local agent sessions'],
        security: [...writeSecurity, { deviceBearerAuth: [] }],
        requestBody: jsonBody(VerifyLocalAgentSessionRequestSchema, { sessionId: 'session-1' }),
        responses: {
          200: jsonResponse(LocalAgentTokenSchema, 'Local-agent bearer token', {
            type: 'bearer',
            access_token: 'synthetic-connection-token',
            expires_in: 600,
            socket_renewal: true,
          }),
          ...errors,
        },
      },
    },
  },
};
