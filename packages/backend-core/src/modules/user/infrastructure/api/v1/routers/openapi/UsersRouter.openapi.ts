import { AccountApiKeySchema, AccountRecoverySchema, AccountHttpErrorSchema } from '../../../../../../../shared/http/openapi/accountSchemas.js';
import { withOperationExamples } from '../../../../../../../shared/http/openapi/contractExamples.js';
import { usersExamples } from './UsersExamples.openapi.js';
import { describeTrimmedEmail } from '../../../../../../../shared/http/openapi/normalizedTextHttpSchema.js';
import { z } from 'zod';
import type { ZodOpenApiOperationObject } from 'zod-openapi';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  DatabaseBooleanSchema,
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../../shared/http/openapi/contractHelpers.js';
import { UserRegistrationRequestSchema } from '../../requests/UserRegistrationRequestSchema.js';
import { AddEmailSignInMethodRequestSchema } from '../../requests/AddEmailSignInMethodRequestSchema.js';
import { UpdateProfileRequestSchema } from '../../requests/UpdateProfileRequestSchema.js';
import { UpdateUserInstructionsRequestSchema } from '../../requests/UpdateUserInstructionsRequestSchema.js';

const timestamp = z.iso.datetime();
const message = z.object({ message: z.string() });
const error = AccountHttpErrorSchema;
const errors = Object.fromEntries(
  [400, 401, 403, 404, 409, 429, 500, 503].map((status) => [
    String(status),
    jsonResponse(error, `HTTP ${status} request, authorization or account-service error`),
  ]),
);
const identity = z.object({
  id: z.string(),
  userId: z.string(),
  provider: z.string(),
  providerUserId: z.string(),
  providerUsername: z.string().optional(),
  providerDisplayName: z.string().optional(),
  email: z.string().optional(),
  verifiedAt: timestamp.optional(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
const authenticator = z.object({
  id: z.string(),
  type: z.string(),
  provider: z.string().optional(),
  nickname: z.string().optional(),
  vendorName: z.string().optional(),
  authenticatorName: z.string().optional(),
  providerIcon: z.string().optional(),
  providerLogoLight: z.string().optional(),
  providerLogoDark: z.string().optional(),
  transports: z.array(z.string()).optional(),
  backedUp: DatabaseBooleanSchema.optional(),
  deviceType: z.string().optional(),
  createdAt: timestamp,
  updatedAt: timestamp,
  lastUsedAt: timestamp.optional(),
});
const currentUser = z
  .object({
    id: z.string(),
    email: z.string().optional(),
    name: z.string().optional(),
    role: z.string(),
    type: z.string(),
    status: z.string(),
    identities: z.array(identity),
    authenticators: z.array(authenticator),
  })
  .meta({ id: 'UsersCurrentUser' });
const instructions = z.object({ instructions: z.string().nullable(), updatedAt: timestamp.nullable() });
const apiKey = AccountApiKeySchema;
const emailChange = z.object({
  availability: z.enum(['available', 'email_delivery_disabled']),
  status: z.enum(['none', 'pending']),
  eligibleEmails: z.array(
    z.object({ email: z.string(), providers: z.array(z.enum(['email', 'google', 'msentra', 'apple'])) }),
  ),
  email: z.string().optional(),
  expiresAt: timestamp.optional(),
  resendAvailableAt: timestamp.optional(),
  resendCount: z.number().optional(),
}).meta({ id: 'AccountEmailChange' });
const verification = z.object({
  currentPassword: z.string().min(1).optional(),
  verificationToken: z.string().min(1).optional(),
  passkeyVerificationToken: z.string().min(1).optional(),
  totpVerificationToken: z.string().min(1).optional(),
});
const recoveryType = z.enum([
  'lost_password',
  'lost_passkey',
  'lost_totp',
  'lost_all_factors',
  'federated_access_lost',
]);
const recovery = AccountRecoverySchema;
const summary = z.object({
  summary: z.object({
    conversations: z.number(),
    integrations: z.number(),
    apiKeys: z.number(),
    workspaces: z.number(),
  }),
});
const tokenBody = z.object({ token: z.string().min(1) });

function operation(
  operationId: string,
  summary: string,
  output: z.ZodType,
  input?: z.ZodType,
  security: ZodOpenApiOperationObject['security'] = writeSecurity,
): ZodOpenApiOperationObject {
  return {
    operationId,
    summary,
    tags: ['Users'],
    security,
    ...(input ? { requestBody: jsonBody(input) } : {}),
    responses: { 200: jsonResponse(output, 'Successful account operation'), ...errors },
  };
}

export const usersHttpContract: HttpApiContract = withOperationExamples(
  {
    router: 'UsersRouter',
    tags: [
      {
        name: 'Users',
        description:
          'Account registration, recovery, profile and personal credentials. Sensitive account mutations enforce assurance policy in addition to authentication.',
      },
    ],
    paths: {
      '/register': {
        post: {
          ...operation(
            'usersRegister',
            'Register an email account',
            z.object({
              userId: z.string(),
              email: z.string().optional(),
              name: z.string().optional(),
              createdAt: timestamp,
              updatedAt: timestamp,
            }),
            UserRegistrationRequestSchema,
            [],
          ),
          description:
            'Registration must be enabled and allowed by deployment policy. Email delivery may require confirmation before login.',
          responses: {
            200: jsonResponse(
              z.object({
                userId: z.string(),
                email: z.string().optional(),
                name: z.string().optional(),
                createdAt: timestamp,
                updatedAt: timestamp,
              }),
              'Registered account',
            ),
            ...errors,
            400: jsonResponse(
              z.object({ errors: z.object({ name: z.string(), message: z.string() }).loose() }),
              'Registration validation error',
            ),
          },
        },
      },
      '/confirm': {
        get: {
          ...operation('usersConfirmEmail', 'Confirm an account email', message, undefined, []),
          parameters: [queryParameter('token', z.string(), undefined, true)],
        },
      },
      '/recover': {
        post: operation(
          'usersRecoverDeletedAccount',
          'Recover an account during its deletion grace period',
          message,
          tokenBody,
          [],
        ),
      },
      '/recover/resend': {
        post: {
          ...operation(
            'usersResendRecoveryEmail',
            'Resend account deletion recovery email',
            message,
            z.object({ email: z.email(), turnstileToken: z.string().min(1).optional() }),
            [],
          ),
          description:
            'Returns the same acknowledgement whether a recoverable account exists. Turnstile proof may be requested.',
        },
      },
      '/recover-access/request': {
        post: {
          ...operation(
            'usersRequestAccessRecovery',
            'Request account access recovery',
            message,
            z.object({ email: z.email(), recoveryType }),
            [],
          ),
          description:
            'Returns an enumeration-resistant acknowledgement. Recovery may require a delay and administrator approval.',
        },
      },
      '/recover-access/status': {
        post: operation(
          'usersGetAccessRecoveryStatus',
          'Get recovery status using an email token',
          recovery,
          tokenBody,
          [],
        ),
      },
      '/recover-access/complete': {
        post: operation(
          'usersCompleteAccessRecovery',
          'Recover account access and set a new password',
          message,
          tokenBody.extend({ newPassword: z.string().min(8).max(256) }),
          [],
        ),
      },
      '/recover-access/cancel': {
        post: operation('usersCancelAccessRecovery', 'Cancel account access recovery', message, tokenBody, []),
      },
      '/account-email-change/confirm': {
        post: operation(
          'usersConfirmAccountEmailChange',
          'Confirm a pending account email change',
          z.object({ status: z.literal('confirmed') }),
          z.object({ token: z.string().min(1).max(1024) }).strict(),
          [],
        ),
      },
      '/me': {
        get: operation(
          'usersGetCurrent',
          'Get your profile, linked identities and authenticators',
          currentUser,
          undefined,
          readSecurity,
        ),
      },
      '/me/events': {
        get: {
          operationId: 'usersStreamEvents',
          summary: 'Stream user events with replay cursors',
          tags: ['Users'],
          security: readSecurity,
          description:
            'Server-sent events begin with retry: 3000. Each event has a monotonic sequence ID, event type and JSON UserEvent data containing ISO occurredAt/createdAt timestamps. Last-Event-ID takes precedence over after. Durable mode replays retained events; heartbeats keep the stream alive. The connection ends on disconnect.',
          parameters: [
            queryParameter('after', z.number(), 'Resume after this event sequence.'),
            {
              name: 'Last-Event-ID',
              in: 'header',
              schema: { type: 'string' },
              description: 'Preferred resume sequence.',
            },
          ],
          responses: {
            200: {
              description: 'Continuous SSE stream',
              headers: {
                'Cache-Control': { schema: { type: 'string' as const, const: 'no-cache, no-transform' } },
                Connection: { schema: { type: 'string' as const, const: 'keep-alive' } },
              },
              content: {
                'text/event-stream': {
                  schema: z.string(),
                  example:
                    'retry: 3000\n\nid: 42\nevent: notification.deleted\ndata: {"sequence":42,"type":"notification.deleted","payload":{"notificationId":"notification-example"}}\n\n',
                },
              },
            },
            ...errors,
          },
        },
      },
      '/me/preferences/instructions': {
        get: operation(
          'usersGetCustomInstructions',
          'Get your custom instructions',
          instructions,
          undefined,
          readSecurity,
        ),
        put: operation(
          'usersReplaceCustomInstructions',
          'Replace or clear your custom instructions',
          instructions,
          UpdateUserInstructionsRequestSchema,
        ),
      },
      '/me/account-email-change': {
        get: operation(
          'usersGetAccountEmailChange',
          'Get eligible emails and pending change status',
          emailChange,
          undefined,
          readSecurity,
        ),
        post: {
          ...operation(
            'usersRequestAccountEmailChange',
            'Request a new account email',
            emailChange,
            verification.extend({ newEmail: describeTrimmedEmail(z.string().trim().check(z.email()).max(320)) }).strict(),
          ),
          responses: { 202: jsonResponse(emailChange, 'Email confirmation pending'), ...errors },
          description:
            'Requires an interactive session and account verification. The new email must satisfy ownership and uniqueness policy.',
        },
        delete: {
          operationId: 'usersCancelAccountEmailChange',
          summary: 'Cancel a pending account email change',
          tags: ['Users'],
          security: writeSecurity,
          responses: { 204: { description: 'Pending change cancelled' }, ...errors },
        },
      },
      '/me/account-email-change/resend': {
        post: operation('usersResendAccountEmailChange', 'Resend pending account email confirmation', emailChange),
      },
      '/me/profile': {
        patch: operation('usersUpdateProfile', 'Update your display name', currentUser,
          UpdateProfileRequestSchema.extend({ name: UpdateProfileRequestSchema.shape.name.meta({
            override: ({ jsonSchema }) => {
              delete jsonSchema.minLength;
              delete jsonSchema.maxLength;
              jsonSchema.pattern = String.raw`^\s*\S[\s\S]{0,119}\s*$`;
              jsonSchema.description = 'Leading and trailing whitespace is trimmed; the resulting name must not be blank. The domain service limits it to 120 UTF-16 code units; supplementary Unicode characters count as two. JSON Schema patterns count Unicode code points, so the server also rejects names exceeding its UTF-16 limit.';
            },
          }) })),
      },
      '/me/password/change': {
        post: operation(
          'usersChangePassword',
          'Change your password',
          message,
          z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(8).max(256) }),
        ),
      },
      '/me/authenticators/{authenticatorId}': {
        patch: {
          ...operation(
            'usersRenameAuthenticator',
            'Rename an authenticator',
            currentUser,
            z.object({ nickname: z.string().max(80).nullish() }),
          ),
          parameters: [pathParameter('authenticatorId')],
        },
        delete: {
          operationId: 'usersRevokeAuthenticator',
          summary: 'Revoke an authenticator',
          description: 'Applies account policy protecting the last usable sign-in method.',
          tags: ['Users'],
          security: writeSecurity,
          parameters: [pathParameter('authenticatorId')],
          responses: { 204: { description: 'Authenticator revoked' }, ...errors },
        },
      },
      '/me/email-sign-in-method': {
        post: operation(
          'usersAddEmailSignInMethod',
          'Add email and password as a sign-in method',
          message,
          AddEmailSignInMethodRequestSchema,
        ),
      },
      '/me/identities/{identityId}': {
        delete: {
          operationId: 'usersUnlinkIdentity',
          summary: 'Unlink a sign-in identity',
          tags: ['Users'],
          security: writeSecurity,
          parameters: [
            pathParameter('identityId'),
            z.string().min(1).optional().meta({
              param: {
                name: 'X-Passkey-Verification-Token',
                in: 'header',
                required: false,
                description: 'One-time passkey verification for identity_linking, required when the session does not satisfy the assurance policy.',
                example: 'synthetic-identity-verification-token',
              },
            }),
          ],
          responses: { 204: { description: 'Identity unlinked' }, ...errors },
        },
      },
      '/me/api-keys': {
        get: operation('usersListApiKeys', 'List your API key metadata', z.array(apiKey), undefined, readSecurity),
        post: {
          ...operation(
            'usersCreateApiKey',
            'Create a personal API key',
            z.object({ apiKey: z.string() }),
            z.object({ name: z.string() }),
          ),
          description:
            'Requires an authenticated human session with the required assurance. The API key secret is returned once.',
        },
      },
      '/me/api-keys/{keyId}': {
        delete: {
          operationId: 'usersRevokeApiKey',
          summary: 'Revoke a personal API key',
          tags: ['Users'],
          security: writeSecurity,
          parameters: [pathParameter('keyId')],
          responses: { 204: { description: 'Key revoked' }, ...errors },
        },
      },
      '/me/deletion/request': {
        post: operation(
          'usersRequestAccountDeletion',
          'Schedule account deletion',
          z.object({ message: z.string(), scheduledFor: timestamp }),
          verification.extend({ confirmationText: z.literal('DELETE MY ACCOUNT') }),
        ),
      },
      '/me/resolve-duplicate/summary': {
        get: operation(
          'usersGetDuplicateSummary',
          'Get resource counts for duplicate-account resolution',
          summary,
          undefined,
          readSecurity,
        ),
      },
      '/me/resolve-duplicate': {
        post: operation(
          'usersResolveDuplicate',
          'Resolve a duplicate account',
          summary,
          verification.extend({ confirmationText: z.literal('DELETE DUPLICATE ACCOUNT') }),
        ),
      },
    },
  },
  usersExamples,
);
