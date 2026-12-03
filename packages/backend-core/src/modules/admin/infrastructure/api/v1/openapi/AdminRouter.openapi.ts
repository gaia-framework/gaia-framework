import { AccountApiKeySchema, AccountRecoverySchema, AccountHttpErrorSchema } from '../../../../../../shared/http/openapi/accountSchemas.js';
import { withOperationExamples } from '../../../../../../shared/http/openapi/contractExamples.js';
import { adminExamples } from './AdminExamples.openapi.js';
import {
  describeTrimmedNonblankText,
  describeTrimmedText,
} from '../../../../../../shared/http/openapi/normalizedTextHttpSchema.js';
import { z } from 'zod';
import type { ZodOpenApiOperationObject, ZodOpenApiResponsesObject } from 'zod-openapi';
import type { HttpApiContract } from '../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  DatabaseTimestampSchema,
  jsonBody,
  jsonResponse,
  pathParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../shared/http/openapi/contractHelpers.js';
import { CreateApiKeyRequestSchema } from '../requests/CreateApiKeyRequestSchema.js';
import { CreateUserRequestSchema } from '../requests/CreateUserRequestSchema.js';
import { UpdateUserRoleRequestSchema } from '../requests/UpdateUserRoleRequestSchema.js';
import { ResolveExternalUserRequestSchema } from '../requests/ResolveExternalUserRequestSchema.js';
import { LookupExternalUserRequestSchema } from '../requests/LookupExternalUserRequestSchema.js';
import { AllowedUserRequestSchema } from '../requests/AllowedUserRequestSchema.js';

const timestamp = z.iso.datetime();
const user = z
  .object({
    id: z.string(),
    type: z.enum(['user', 'service']),
    servicePurpose: z.enum(['general', 'bot']).nullish(),
    email: z.string().optional(),
    name: z.string().optional(),
    status: z.enum(['pending', 'confirmed', 'active', 'pending_deletion', 'purged']),
    role: z.enum(['user', 'admin', 'owner']),
    createdAt: timestamp,
    updatedAt: timestamp,
    createdBy: z.string().nullish(),
    deletionRequestedAt: timestamp.nullish(),
    deletionScheduledForAt: timestamp.nullish(),
    purgedAt: timestamp.nullish(),
    stateVersion: z.number().optional(),
    authSessionVersion: z.number().optional(),
  })
  .meta({ id: 'AdminUser' });
const key = AccountApiKeySchema;
const service = user.pick({ id: true, name: true, type: true, servicePurpose: true, status: true });
const botCredential = z.object({
  service,
  apiKey: z.object({
    id: z.string(),
    name: z.string(),
    authorizationMode: z.literal('scoped'),
    capabilities: z.array(z.string()),
    secret: z.string(),
  }),
});
const recovery = AccountRecoverySchema;
const error = AccountHttpErrorSchema;
const text = (description: string) => ({ description, content: { 'text/html': { schema: z.string() } } });
const errors = {
  400: jsonResponse(error, 'Invalid request fields'),
  401: jsonResponse(error, 'Authentication required'),
  403: {
    description: 'Administrator authorization or additional assurance required',
    content: { 'application/json': { schema: error }, 'text/html': { schema: z.string() } },
  },
  500: {
    description: 'Internal server error',
    content: { 'text/html': { schema: z.string() }, 'application/json': { schema: error } },
  },
};
const proof = {
  name: 'x-passkey-verification-token',
  in: 'header' as const,
  schema: { type: 'string' as const },
  description: 'Optional one-time passkey step-up or CLI operation verification token bound to this action.',
};

function operation(
  operationId: string,
  summary: string,
  responses: ZodOpenApiResponsesObject,
  input?: z.ZodType,
  parameters: ZodOpenApiOperationObject['parameters'] = [],
  read = false,
): ZodOpenApiOperationObject {
  return {
    operationId,
    summary,
    tags: ['Administration'],
    security: read ? readSecurity : writeSecurity,
    parameters: read ? parameters : [...parameters, proof],
    ...(input ? { requestBody: jsonBody(input) } : {}),
    responses: { ...errors, ...responses },
  };
}

export const adminHttpContract: HttpApiContract = withOperationExamples(
  {
    router: 'AdminRouter',
    tags: [
      {
        name: 'Administration',
        description:
          'All operations require administrator authorization. Credential, user-role, deletion, recovery approval and allowlist mutations additionally enforce per-action assurance; API keys cannot satisfy human verification. Responses use Cache-Control: no-store.',
      },
    ],
    paths: {
      '/credential-verification': {
        get: {
          operationId: 'adminGetCredentialVerification',
          summary: 'Preview credential verification for the current administrator session',
          tags: ['Administration'],
          security: readSecurity.filter(scheme => !('apiKeyAuth' in scheme)),
          responses: {
            200: jsonResponse(
              z.object({
                requiredLevel: z.enum(['elevated', 'phishing_resistant']).nullable(),
                satisfied: z.boolean(),
                maxAgeMinutes: z.number(),
              }),
              'Current verification requirement. A null level means assurance is disabled. Each credential change checks the session again.',
            ),
            401: errors[401],
            403: jsonResponse(error, 'Administrator or owner session required. API keys cannot preview interactive verification.'),
            500: errors[500],
          },
        },
      },
      '/api-keys': {
        get: operation(
          'adminListApiKeys',
          'List API key metadata',
          { 200: jsonResponse(z.array(key), 'API keys without secret values') },
          undefined,
          [],
          true,
        ),
        post: operation(
          'adminCreateApiKey',
          'Create an administrator-managed API key',
          { 201: jsonResponse(z.object({ apiKey: z.string() }), 'API key secret, returned once') },
          CreateApiKeyRequestSchema,
        ),
      },
      '/api-keys/{id}': {
        delete: operation(
          'adminRevokeApiKey',
          'Revoke an API key',
          { 204: { description: 'API key revoked' }, 404: jsonResponse(error, 'API key not found') },
          undefined,
          [pathParameter('id')],
        ),
      },
      '/bot-services': {
        get: operation(
          'adminListBotServices',
          'List bot service users and credential metadata',
          {
            200: jsonResponse(
              z.array(
                z.object({
                  service: service.extend({ createdAt: timestamp, updatedAt: timestamp }),
                  credentials: z.array(key),
                }),
              ),
              'Bot service summaries',
            ),
          },
          undefined,
          [],
          true,
        ),
        post: operation(
          'adminCreateBotService',
          'Provision a bot service user and scoped API key',
          { 201: jsonResponse(botCredential, 'Bot service and one-time key secret') },
          z.object({ name: describeTrimmedNonblankText(z.string().trim().min(1).max(80)) }).strict(),
        ),
      },
      '/bot-services/{id}/rotate': {
        post: operation(
          'adminRotateBotServiceKey',
          'Rotate a bot service API key',
          {
            201: jsonResponse(botCredential, 'Replacement key secret'),
            404: jsonResponse(error, 'Bot service or credential not found'),
          },
          z.object({ keyId: z.uuid() }).strict(),
          [pathParameter('id')],
        ),
      },
      '/bot-services/{id}': {
        delete: operation(
          'adminDeleteBotService',
          'Delete a bot service user',
          { 204: { description: 'Bot service deleted' }, 404: jsonResponse(error, 'Bot service not found') },
          undefined,
          [pathParameter('id')],
        ),
      },
      '/operations/status': {
        get: operation(
          'adminGetOperationsStatus',
          'Get backend operational status',
          {
            200: jsonResponse(
              z.object({
                version: z.string(),
                commit: z.string().nullable(),
                deploymentMode: z.string(),
                processRole: z.string(),
                migrationMode: z.string(),
                ready: z.boolean(),
                dependencies: z.record(z.string(), z.enum(['ready', 'unavailable'])),
                observedAt: timestamp,
              }),
              'Operations snapshot',
            ),
          },
          undefined,
          [],
          true,
        ),
      },
      '/users': {
        get: operation(
          'adminListUsers',
          'List users and their sign-in providers',
          {
            200: jsonResponse(
              z.array(
                user
                  .pick({
                    id: true,
                    email: true,
                    name: true,
                    role: true,
                    status: true,
                    type: true,
                    servicePurpose: true,
                    createdAt: true,
                    updatedAt: true,
                    createdBy: true,
                  })
                  .extend({ providers: z.array(z.string()) }),
              ),
              'User summaries',
            ),
          },
          undefined,
          [],
          true,
        ),
        post: operation(
          'adminCreateUser',
          'Create a user or general service account',
          {
            201: text('User created successfully'),
            400: {
              description: 'Invalid user fields or forbidden owner role',
              content: { 'application/json': { schema: error }, 'text/html': { schema: z.string() } },
            },
          },
          CreateUserRequestSchema.meta({
            override: {
              if: { properties: { type: { const: 'user' } }, required: ['type'] },
              then: { not: { properties: { servicePurpose: {} }, required: ['servicePurpose'] } },
            },
          }),
        ),
      },
      '/users/{id}': {
        get: operation(
          'adminGetUser',
          'Get a user',
          { 200: jsonResponse(user, 'User'), 404: jsonResponse(error, 'User not found') },
          undefined,
          [pathParameter('id')],
          true,
        ),
        put: operation(
          'adminUpdateUserRole',
          'Update a user role',
          { 200: text('User role updated successfully') },
          UpdateUserRoleRequestSchema,
          [pathParameter('id')],
        ),
        delete: operation('adminDeleteUser', 'Delete a user', { 200: text('User deleted successfully') }, undefined, [
          pathParameter('id'),
        ]),
      },
      '/external-user-lookups': {
        post: operation(
          'adminLookupExternalUser',
          'Look up a linked external identity',
          {
            200: jsonResponse(
              z.discriminatedUnion('linked', [
                z.object({ linked: z.literal(false) }),
                z.object({ linked: z.literal(true), user: z.object({ id: z.string() }) }),
              ]),
              'External identity lookup',
            ),
          },
          LookupExternalUserRequestSchema,
        ),
      },
      '/external-user-resolutions': {
        post: operation(
          'adminResolveExternalUser',
          'Resolve an external identity into a GAIA user',
          { 200: jsonResponse(user, 'Resolved user') },
          ResolveExternalUserRequestSchema,
        ),
      },
      '/recovery/access-requests': {
        get: operation(
          'adminListAccessRecoveryRequests',
          'List pending account recovery approvals',
          { 200: jsonResponse(z.array(recovery), 'Recovery requests') },
          undefined,
          [proof],
          true,
        ),
      },
      '/recovery/access-requests/{id}/approve': {
        post: operation(
          'adminApproveAccessRecovery',
          'Approve an account recovery request',
          { 200: jsonResponse(z.object({ message: z.string() }), 'Recovery approved') },
          undefined,
          [pathParameter('id')],
        ),
      },
      '/recovery/access-requests/{id}/reject': {
        post: operation(
          'adminRejectAccessRecovery',
          'Reject an account recovery request',
          { 200: jsonResponse(z.object({ message: z.string() }), 'Recovery rejected') },
          z.object({ reason: describeTrimmedText(z.string().trim().max(300).optional()) }),
          [pathParameter('id')],
        ),
      },
      '/allowed-users': {
        get: operation(
          'adminListAllowedUsers',
          'List allowed email addresses',
          {
            200: jsonResponse(
              z.array(
                z.object({
                  id: z.string(),
                  email: z.string(),
                  addedBy: z.string().optional(),
                  addedAt: DatabaseTimestampSchema.optional(),
                }),
              ),
              'Allowed users',
            ),
          },
          undefined,
          [],
          true,
        ),
        post: operation(
          'adminAddAllowedUser',
          'Allow an email address to sign in',
          { 201: text('Allowed user added') },
          AllowedUserRequestSchema,
        ),
      },
      '/allowed-users/{email}': {
        delete: operation(
          'adminRemoveAllowedUser',
          'Remove an email from the allowlist',
          { 200: text('Allowed user removed') },
          undefined,
          [
            pathParameter('email', AllowedUserRequestSchema.shape.email
              .describe('Email address encoded as one URL path segment.')
              .meta({ examples: ['alex+test@example.com'] })),
          ],
        ),
      },
    },
  },
  adminExamples,
);
