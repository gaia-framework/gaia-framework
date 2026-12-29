import { z } from 'zod';
import type { ZodOpenApiOperationObject } from 'zod-openapi';
import type { HttpApiContract } from '../../../../../shared/http/openapi/HttpApiContract.js';
import {
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../shared/http/openapi/contractHelpers.js';
import { withHttpExamples } from '../../../../../shared/http/openapi/contractExamples.js';
import { connectedDeviceRequestExamples, connectedDeviceSuccessExamples } from './ConnectedDeviceHttpExamples.js';
import {
  ActivateMqttCredentialSchema,
  CreateEnrollmentSchema,
  CreateEventRuleSchema,
  EventRuleEffectSchema,
  EmbeddedCheckInSchema,
  EmbeddedSessionSchema,
  RedeemEnrollmentSchema,
  RotateCredentialSchema,
  UpdateDeviceSchema,
  UpdateEventRuleSchema,
} from '../requests/ConnectedDeviceRequestSchemas.js';
import {
  connectedDevice,
  credentialRotation,
  deviceAudit,
  deviceCommandHistory,
  deviceConnection,
  deviceEnrollment,
  deviceEvent,
  deviceJsonObject,
  deviceRule,
  deviceRuntime,
  deviceRuntimeKind,
  deviceTimestamp,
} from './ConnectedDeviceResponseSchemas.js';

const deviceError = z
  .object({
    error: z.union([z.string(), deviceJsonObject]),
    code: z.string().optional(),
    status: z.number().optional(),
    details: z.json().optional(),
  })
  .loose();
const errors = (statuses = [400, 401, 403, 404, 409, 500]) =>
  Object.fromEntries(statuses.map((status) => [status, jsonResponse(deviceError, `Request failed (${status}).`)]));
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
      tags: ['Connected devices'],
      security: readSecurity,
      responses: { 200: jsonResponse(schema, 'Successful response.'), ...errors() },
      ...extra,
    },
    connectedDeviceSuccessExamples[operationId],
    connectedDeviceRequestExamples[operationId],
  );
const auditParameters = [
  queryParameter('limit', z.number().int().min(1).max(100).default(50)),
  queryParameter('offset', z.number().int().min(0).max(10_000).default(0)),
];
const rangeParameters = [
  queryParameter('from', deviceTimestamp, 'Inclusive history start; must precede to.'),
  queryParameter('to', deviceTimestamp, 'History end; must follow from.'),
];
const eventParameters = [
  ...auditParameters,
  queryParameter('deviceId', z.string().min(1)),
  queryParameter('eventType', z.string().min(1).max(160)),
  queryParameter('severity', z.enum(['info', 'warn', 'error'])),
  queryParameter(
    'hasMedia',
    z.string(),
    'Use true for events with media or false for events without media. Omit or leave empty for all events. Other nonempty values retain their legacy true meaning.',
  ),
  ...rangeParameters,
];
const commandParameters = [
  ...auditParameters,
  queryParameter('status', z.string().min(1).max(80)),
  queryParameter('statusGroup', z.literal('attention')),
  queryParameter('action', z.string().min(1).max(160)),
  queryParameter('runtimeKind', deviceRuntimeKind),
  ...rangeParameters,
];
const deviceId = [pathParameter('deviceId')];
const noContent = { 204: { description: 'Completed; no response body.' }, ...errors() };
const deviceSecurity: Array<Record<string, string[]>> = [{ deviceAuth: [] }, { deviceBearerAuth: [] }];

export const connectedDevicesHttpContract: HttpApiContract = {
  router: 'ConnectedDevicesRouter',
  tags: [
    {
      name: 'Connected devices',
      description:
        'Device enrollment, credentials, history, embedded polling and event rules. User management operations and device-credential operations use separate authorization.',
    },
  ],
  components: {
    schemas: { ConnectedDeviceEventRuleEffect: EventRuleEffectSchema },
    securitySchemes: {
      deviceBearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'Device key',
        description: 'Compatibility syntax for a device key, not an account access token.',
      },
    },
  },
  paths: {
    '/': {
      get: operation(
        'listConnectedDevices',
        'List owned connected devices',
        z.object({ devices: z.array(connectedDevice) }),
      ),
    },
    '/enrollments': {
      get: operation(
        'listDeviceEnrollments',
        'List device enrollments',
        z.object({ enrollments: z.array(deviceEnrollment) }),
        {
          parameters: [
            ...auditParameters,
            queryParameter('status', z.enum(['pending', 'consumed', 'expired', 'revoked'])),
          ],
        },
      ),
      post: operation(
        'createDeviceEnrollment',
        'Create a device enrollment',
        z.object({ enrollment: deviceEnrollment, userCode: z.string() }),
        {
          security: writeSecurity,
          requestBody: jsonBody(CreateEnrollmentSchema, { label: 'My workstation', expiresInMinutes: 10 }),
          responses: {
            201: jsonResponse(
              z.object({ enrollment: deviceEnrollment, userCode: z.string() }),
              'Enrollment code; shown only when created.',
            ),
            ...errors(),
          },
        },
      ),
    },
    '/enrollments/{enrollmentId}/revoke': {
      post: operation('revokeDeviceEnrollment', 'Revoke an enrollment', z.object({ enrollment: deviceEnrollment }), {
        parameters: [pathParameter('enrollmentId')],
        security: writeSecurity,
      }),
    },
    '/enrollments/redeem': {
      post: operation(
        'redeemDeviceEnrollment',
        'Redeem an enrollment code',
        credentialRotation.extend({ device: connectedDevice }),
        {
          security: [],
          requestBody: jsonBody(RedeemEnrollmentSchema, { code: 'EXAMPLE-CODE', deviceName: 'My workstation' }),
          description:
            'The single-use enrollment code authorizes this operation. deviceKey and MQTT credentials are returned only at provisioning; do not log response bodies.',
          responses: {
            201: jsonResponse(credentialRotation.extend({ device: connectedDevice }), 'Provisioned device credential.'),
            ...errors([400, 403, 404, 409, 429, 500, 503]),
          },
        },
      ),
    },
    '/credentials/rotate': {
      post: operation(
        'rotateDeviceCredentialWithKey',
        'Rotate credentials using the current device key',
        credentialRotation,
        {
          security: deviceSecurity,
          requestBody: { ...jsonBody(RotateCredentialSchema), required: false },
          description:
            'Accepts Authorization: Device <key>, or Bearer <key> for compatibility. The raw replacement key is returned once.',
          responses: {
            201: jsonResponse(credentialRotation, 'Replacement device credential.'),
            ...errors([400, 401, 403, 404, 409, 500, 503]),
          },
        },
      ),
    },
    '/credentials/activate-mqtt': {
      post: operation(
        'activateDeviceMqttCredential',
        'Activate MQTT credential after session admission',
        z.object({}),
        {
          security: deviceSecurity,
          requestBody: jsonBody(ActivateMqttCredentialSchema),
          responses: noContent,
        },
      ),
    },
    '/media': {
      post: operation('uploadDeviceMedia', 'Upload a connected-device image', z.object({}), {
        security: deviceSecurity,
        description:
          'Requires a device key. Multipart image is required. metadata is a JSON object encoded as a string; invalid metadata is ignored. The configured upload limit is enforced before storage.',
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['file'],
                properties: {
                  file: { type: 'string', format: 'binary' },
                  source: { type: 'string', maxLength: 80 },
                  eventType: { type: 'string', maxLength: 160 },
                  reason: { type: 'string', maxLength: 200 },
                  metadata: { type: 'string', examples: ['{"camera":"front"}'] },
                },
              },
            },
          },
        },
        responses: {
          201: jsonResponse(
            z.object({
              mediaId: z.string(),
              media: z
                .object({
                  id: z.string(),
                  type: z.literal('image'),
                  mimeType: z.string(),
                  fileName: z.string(),
                  signedUrl: z.string(),
                  signedUrlExpiresAt: deviceTimestamp,
                  fileSize: z.number(),
                  origin: z.literal('connected_device'),
                  status: z.enum(['ready', 'deletion_pending']),
                  createdAt: deviceTimestamp,
                  updatedAt: deviceTimestamp,
                })
                .loose(),
              mimeType: z.string(),
              fileSize: z.number(),
            }),
            'Uploaded image reference.',
          ),
          ...errors([400, 401, 403, 413, 415, 422, 429, 500, 503]),
        },
      }),
    },
    '/embedded/sessions': {
      post: operation('createEmbeddedDeviceSession', 'Start an embedded HTTP polling session', z.object({}), {
        security: deviceSecurity,
        requestBody: jsonBody(EmbeddedSessionSchema),
        responses: {
          201: jsonResponse(
            z.object({
              sessionId: z.string(),
              serverTime: deviceTimestamp,
              pollIntervalMs: z.number(),
              maxCommandsPerCheckIn: z.number(),
              maxPayloadBytes: z.number(),
            }),
            'Embedded session and polling limits.',
          ),
          ...errors([400, 401, 403, 404, 409, 429, 500]),
        },
      }),
    },
    '/embedded/check-ins': {
      post: operation('checkInEmbeddedDevice', 'Poll commands and acknowledge device results', z.object({}), {
        security: deviceSecurity,
        requestBody: jsonBody(EmbeddedCheckInSchema),
        responses: {
          200: jsonResponse(
            z.object({
              serverTime: deviceTimestamp,
              pollIntervalMs: z.number(),
              commands: z.array(
                z.object({
                  id: z.string(),
                  action: z.string(),
                  payload: z.json().optional(),
                  expiresAt: deviceTimestamp,
                }),
              ),
              eventAcknowledgments: z
                .array(
                  z.object({
                    sourceEventId: z.string(),
                    status: z.enum(['accepted', 'duplicate', 'expired', 'rejected']),
                  }),
                )
                .optional(),
            }),
            'Pending commands and event acknowledgment receipts.',
          ),
          ...errors([400, 401, 403, 404, 409, 429, 500]),
        },
      }),
    },
    '/device-runtimes': {
      get: operation(
        'listDeviceRuntimes',
        'List configured device runtimes',
        z.object({ runtimes: z.array(deviceRuntime) }),
      ),
    },
    '/event-rules': {
      get: operation('listDeviceEventRules', 'List device event rules', z.object({ rules: z.array(deviceRule) }), {
        parameters: [
          ...auditParameters,
          queryParameter('deviceId', z.string().min(1)),
          queryParameter('eventType', z.string().min(1).max(160)),
          queryParameter('enabled', z.string(), 'Use true for enabled rules or false for disabled rules. Omit for both. An empty value still means false and other nonempty values mean true.'),
        ],
      }),
      post: operation('createDeviceEventRule', 'Create an event rule', z.object({ rule: deviceRule }), {
        security: writeSecurity,
        requestBody: jsonBody(CreateEventRuleSchema),
        responses: { 201: jsonResponse(z.object({ rule: deviceRule }), 'Created event rule.'), ...errors() },
      }),
    },
    '/event-rules/{ruleId}': {
      patch: operation('updateDeviceEventRule', 'Update an event rule', z.object({ rule: deviceRule }), {
        security: writeSecurity,
        parameters: [pathParameter('ruleId')],
        requestBody: jsonBody(UpdateEventRuleSchema),
      }),
      delete: operation('deleteDeviceEventRule', 'Delete an event rule', z.object({}), {
        security: writeSecurity,
        parameters: [pathParameter('ruleId')],
        responses: noContent,
      }),
    },
    '/events': {
      get: operation(
        'listFleetDeviceEvents',
        'List device events across the fleet',
        z.object({ events: z.array(deviceEvent) }),
        { parameters: eventParameters },
      ),
    },
    '/commands': {
      get: operation(
        'listFleetDeviceCommands',
        'List device command history across the fleet',
        z.object({ commands: z.array(deviceCommandHistory) }),
        { parameters: [...commandParameters, queryParameter('deviceId', z.string().min(1))] },
      ),
    },
    '/{deviceId}': {
      get: operation('getConnectedDevice', 'Get an owned device', connectedDevice, { parameters: deviceId }),
      patch: operation('updateConnectedDevice', 'Update device defaults', connectedDevice, {
        parameters: deviceId,
        security: writeSecurity,
        requestBody: jsonBody(UpdateDeviceSchema),
      }),
      delete: operation('deleteConnectedDevice', 'Delete a connected device', z.object({}), {
        parameters: deviceId,
        security: writeSecurity,
        responses: noContent,
      }),
    },
    '/{deviceId}/disconnect': {
      post: operation('disconnectConnectedDevice', 'Disconnect a connected device', connectedDevice, {
        parameters: deviceId,
        security: writeSecurity,
      }),
    },
    '/{deviceId}/revoke': {
      post: operation('revokeConnectedDevice', 'Revoke a connected device', connectedDevice, {
        parameters: deviceId,
        security: writeSecurity,
      }),
    },
    '/{deviceId}/credentials/rotate': {
      post: operation('rotateOwnedDeviceCredential', 'Rotate an owned device credential', credentialRotation, {
        parameters: deviceId,
        security: writeSecurity,
        responses: { 201: jsonResponse(credentialRotation, 'Replacement device credential.'), ...errors() },
      }),
    },
    '/{deviceId}/connections': {
      get: operation(
        'listDeviceConnections',
        'List connection history',
        z.object({ connections: z.array(deviceConnection) }),
        { parameters: deviceId },
      ),
    },
    '/{deviceId}/audit': {
      get: operation('listDeviceAudit', 'List action audit records', z.object({ audit: z.array(deviceAudit) }), {
        parameters: [...deviceId, ...auditParameters],
      }),
    },
    '/{deviceId}/events': {
      get: operation('listDeviceEvents', 'List events for a device', z.object({ events: z.array(deviceEvent) }), {
        parameters: [...deviceId, ...eventParameters],
      }),
    },
    '/{deviceId}/commands': {
      get: operation(
        'listDeviceCommands',
        'List commands for a device',
        z.object({ commands: z.array(deviceCommandHistory) }),
        { parameters: [...deviceId, ...commandParameters] },
      ),
    },
  },
};
