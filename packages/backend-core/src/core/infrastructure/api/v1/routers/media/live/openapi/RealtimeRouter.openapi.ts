import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../../shared/http/openapi/HttpApiContract.js';
import { errorResponses, jsonResponse, mediaOperation, userWriteSecurity } from '../../shared/openapi/MediaHttpSchemas.js';
import { HttpErrorSchema } from '../../../../../../../../shared/http/openapi/contractHelpers.js';

const bootstrapErrors = {
  ...errorResponses([400, 429, 500, 503]),
  401: {
    description: 'Missing, invalid, expired or revoked credentials. Rejected before contacting the provider.',
    headers: {
      'WWW-Authenticate': {
        description: 'Bearer authentication challenge when bearer/session authentication fails. API-key failures may omit it.',
        schema: { type: 'string' as const },
        example: 'Bearer realm="gaia-api", error="invalid_request"',
      },
    },
    content: {
      'application/json': {
        schema: HttpErrorSchema,
        example: { error: 'Unauthorized: Missing bearer token' },
      },
    },
  },
  403: {
    description: 'Cookie CSRF/origin validation failed, the account is unavailable, or a scoped API key is not permitted.',
    content: {
      'application/json': {
        schema: HttpErrorSchema,
        example: { error: 'CSRF validation failed', code: 'csrf_validation_failed' },
      },
    },
  },
  502: {
    description: 'OpenAI rejected the bootstrap request or returned an invalid client secret/SDP answer. Raw provider errors are not exposed.',
    content: {
      'application/json': {
        schema: HttpErrorSchema,
        examples: {
          providerRejected: {
            value: {
              error: 'Realtime provider could not complete the bootstrap request.',
              code: 'realtime_provider_request_failed',
              status: 502,
              details: { provider: 'openai', upstreamStatus: 429 },
            },
          },
          invalidResponse: {
            value: {
              error: 'Realtime provider returned an invalid client secret.',
              code: 'realtime_provider_invalid_response',
              status: 502,
            },
          },
        },
      },
    },
  },
};

const bootstrapAuthentication =
  'Requires a valid GAIA bearer token, full API key or browser session. Scoped API keys are not accepted. ' +
  'When an access cookie is present on a bearer/session request, send X-GAIA-CSRF for that session and an allowed Origin; ' +
  'Sec-Fetch-Site, when present, must be same-origin or same-site. Adding a bearer header does not bypass cookie CSRF checks. ' +
  'The browser SDK obtains CSRF from the authenticated session endpoint. Provider credentials/configuration must be available.';

const config = z.object({
  instructions: z.string().optional(),
  useUserInstructions: z.boolean().optional(),
  tools: z.array(z.object({ name: z.string() })).optional(),
  model: z.string().optional(),
  voice: z.string().optional(),
  useAudio: z.boolean().optional(),
});
const voice = z.object({
  id: z.string(),
  displayName: z.string(),
  type: z.string().optional(),
  tone: z.string().optional(),
  description: z.string().optional(),
});
export const realtimeHttpContract: HttpApiContract = {
  router: 'RealtimeRouter',
  tags: [
    {
      name: 'Realtime',
      description:
        'Realtime provider discovery and authenticated WebRTC bootstrap. Media/data-channel protocols are documented separately.',
    },
  ],
  paths: {
    '/providers': {
      get: mediaOperation('listRealtimeProviders', 'List realtime speech providers', {
        tags: ['Realtime'],
        security: [],
        responses: {
          200: jsonResponse(
            z.object({
              providers: z.array(
                z.object({
                  name: z.string(),
                  enabled: z.boolean(),
                  defaultModel: z.string(),
                  defaultVoice: z.string(),
                  models: z.array(z.object({ id: z.string(), displayName: z.string() })),
                  voices: z.array(voice),
                }),
              ),
            }),
          ),
          ...errorResponses([500]),
        },
      }),
    },
    '/sessions': {
      post: mediaOperation('createRealtimeSession', 'Create an ephemeral provider session', {
        tags: ['Realtime'],
        security: userWriteSecurity,
        description:
          `${bootstrapAuthentication} Returns the OpenAI client-secret value as a JSON string. Never log the returned secret.`,
        requestBody: { required: false, content: { 'application/json': { schema: config } } },
        responses: {
          200: jsonResponse(z.string(), 'Ephemeral provider client secret as a JSON string.'),
          ...bootstrapErrors,
        },
      }),
    },
    '/': {
      post: mediaOperation('exchangeRealtimeSdp', 'Exchange a WebRTC offer', {
        tags: ['Realtime'],
        security: userWriteSecurity,
        description:
          `${bootstrapAuthentication} Accepts a raw SDP offer or a JSON offer plus session configuration. SDP bytes, including line endings, are preserved. The controller sends a string using Express default text/html content type.`,
        requestBody: {
          required: true,
          content: {
            'application/sdp': { schema: z.string().min(1).regex(/\S/), example: 'v=0\r\n' },
            'application/json': { schema: config.extend({ offer: z.string().min(1).regex(/\S/) }) },
          },
        },
        responses: {
          200: { description: 'SDP answer text.', content: { 'text/html': { schema: z.string() } } },
          ...bootstrapErrors,
        },
      }),
    },
  },
};
