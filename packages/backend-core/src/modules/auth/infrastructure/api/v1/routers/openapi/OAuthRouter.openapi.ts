import {
  AuthorizeRequestSchema,
  AuthorizationCodeTokenRequestSchema,
  TokenRequestSchema,
  RevokeRequestSchema,
  OperationAuthorizationRequestSchema,
  CompleteOperationAuthorizationSchema,
} from '../../requests/OAuthRequestSchemas.js';
import { withOperationExamples } from '../../../../../../../shared/http/openapi/contractExamples.js';
import { oauthExamples } from './AuthExamples.openapi.js';
import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
} from '../../../../../../../shared/http/openapi/contractHelpers.js';
import {
  adminOperationActionSchema,
  authErrorSchema,
  humanReadSecurity,
  humanWriteSecurity,
  oauthTokenSchema,
} from './AuthSchemas.openapi.js';

const errors = {
  400: jsonResponse(authErrorSchema, 'Invalid OAuth request'),
  401: jsonResponse(authErrorSchema, 'Missing, expired or invalid authentication credentials'),
  403: jsonResponse(authErrorSchema, 'Interactive session or assurance required'),
  429: jsonResponse(z.object({ error: z.string() }), 'Rate limited'),
  500: jsonResponse(authErrorSchema, 'Unexpected OAuth failure; internal details are not returned'),
};
const redirect = z.object({ redirectTo: z.string() });
const nativeAuthorizationDescription =
  'Discovered native apps use native_mode=self_hosted, their registered redirect URI, and a 43-character base64url S256 challenge. The callback includes the issuer (iss) and state, with an authorization code on success or error=access_denied when authorization is denied.';

export const oauthHttpContract: HttpApiContract = withOperationExamples(
  {
    router: 'OAuthRouter',
    tags: [
      {
        name: 'OAuth',
        description: 'CLI and native app authorization-code and refresh-token flows with PKCE; responses are never cached.',
      },
    ],
    paths: {
      '/authorize': {
        get: {
          operationId: 'oauthAuthorize',
          summary: 'Start CLI or native app OAuth authorization',
          tags: ['OAuth'],
          security: [],
          description:
            'An existing browser cookie may be used; otherwise redirects to interactive sign-in. Redirect URIs and clients must match deployment policy. PKCE uses S256. ' + nativeAuthorizationDescription,
          parameters: Object.entries(AuthorizeRequestSchema.shape).map(([name, schema]) =>
            queryParameter(name, schema, undefined, !schema.safeParse(undefined).success),
          ),
          responses: {
            302: {
              description: 'Redirect to sign-in or the registered callback',
              headers: { Location: { schema: { type: 'string' as const } } },
            },
            ...errors,
          },
        },
      },
      '/authorize/complete': {
        post: {
          operationId: 'oauthCompleteAuthorization',
          summary: 'Complete CLI or native app authorization using a human session',
          description: nativeAuthorizationDescription,
          tags: ['OAuth'],
          security: humanWriteSecurity,
          requestBody: jsonBody(AuthorizeRequestSchema),
          responses: {
            200: jsonResponse(redirect, 'Registered callback URL carrying the authorization result and state'),
            ...errors,
          },
        },
      },
      '/token': {
        post: {
          operationId: 'oauthExchangeToken',
          summary: 'Exchange an authorization code or rotate a refresh token',
          tags: ['OAuth'],
          security: [],
          requestBody: {
            required: true,
            content: { 'application/x-www-form-urlencoded': { schema: TokenRequestSchema } },
          },
          responses: {
            200: jsonResponse(oauthTokenSchema, 'Access and rotated refresh token'),
            ...errors,
            415: jsonResponse(authErrorSchema, 'Form encoding required'),
          },
        },
      },
      '/revoke': {
        post: {
          operationId: 'oauthRevokeToken',
          summary: 'Revoke a refresh token',
          tags: ['OAuth'],
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/x-www-form-urlencoded': {
                schema: RevokeRequestSchema,
              },
            },
          },
          responses: {
            200: { description: 'Revocation processed, including unknown tokens; empty body' },
            ...errors,
            415: jsonResponse(authErrorSchema, 'Form encoding required'),
          },
        },
      },
      '/operation-authorizations': {
        post: {
          operationId: 'oauthStartOperationAuthorization',
          summary: 'Start approval of an administrator CLI operation',
          description:
            'Requires a gaia-admin-cli human session. The browser completes the operation authorization with sufficient assurance.',
          tags: ['OAuth'],
          security: humanWriteSecurity,
          requestBody: jsonBody(OperationAuthorizationRequestSchema),
          responses: {
            201: jsonResponse(
              z.object({ requestId: z.string(), authorizationUrl: z.string(), expiresIn: z.number() }),
              'Browser authorization request',
            ),
            ...errors,
          },
        },
      },
      '/operation-authorizations/{id}': {
        get: {
          operationId: 'oauthGetOperationAuthorization',
          summary: 'Get the action requiring administrator approval',
          tags: ['OAuth'],
          security: humanReadSecurity,
          parameters: [pathParameter('id')],
          responses: {
            200: jsonResponse(
              z.object({ action: adminOperationActionSchema, expiresAt: z.iso.datetime() }),
              'Pending action',
            ),
            ...errors,
            404: jsonResponse(authErrorSchema, 'Operation request does not belong to the signed-in user'),
          },
        },
      },
      '/operation-authorizations/{id}/complete': {
        post: {
          operationId: 'oauthCompleteOperationAuthorization',
          summary: 'Approve an administrator operation',
          tags: ['OAuth'],
          security: humanWriteSecurity,
          parameters: [pathParameter('id')],
          requestBody: { ...jsonBody(CompleteOperationAuthorizationSchema), required: false },
          responses: {
            200: jsonResponse(redirect, 'Callback URL containing a one-time authorization code'),
            ...errors,
          },
        },
      },
      '/operation-authorizations/token': {
        post: {
          operationId: 'oauthExchangeOperationAuthorization',
          summary: 'Exchange an operation authorization code',
          tags: ['OAuth'],
          security: [],
          requestBody: jsonBody(AuthorizationCodeTokenRequestSchema),
          responses: {
            200: jsonResponse(
              z.object({ verificationToken: z.string(), action: adminOperationActionSchema, expiresIn: z.number() }),
              'Operation-scoped verification token',
            ),
            ...errors,
          },
        },
      },
    },
  },
  oauthExamples,
);
