import { OperationAuthorizationRequestSchema } from '../../requests/OAuthRequestSchemas.js';
import {
  StartPasskeyStepUpRequestSchema,
  StartTotpStepUpRequestSchema,
  StartSelfServiceVerificationRequestSchema,
} from '../../requests/AuthRequestSchemas.js';
import { z } from 'zod';

export const sessionSummarySchema = z
  .object({
    id: z.string(),
    clientId: z.string(),
    clientLabel: z.string(),
    scopes: z.array(z.string()),
    assuranceLevel: z.enum(['baseline', 'elevated', 'phishing_resistant']),
    authenticationProvider: z.enum(['email', 'passkey', 'google', 'msentra', 'apple']).optional(),
    authenticationAccountType: z.enum(['organization', 'personal']).optional(),
    authenticationTenantId: z.string().optional(),
    createdAt: z.iso.datetime(),
    lastUsedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    current: z.boolean(),
  })
  .meta({ id: 'AuthAuthorizationSessionSummary' });
export const oauthTokenSchema = z
  .object({
    access_token: z.string(),
    token_type: z.literal('Bearer'),
    expires_in: z.number(),
    refresh_token: z.string(),
    scope: z.string(),
    session: sessionSummarySchema,
  })
  .meta({ id: 'AuthAuthorizationToken' });
export const browserSessionSchema = z
  .object({ session: sessionSummarySchema, expiresIn: z.number(), csrfToken: z.string() })
  .meta({ id: 'AuthBrowserSession' });
export const totpChallengeSchema = z.object({
  requiresTotp: z.literal(true),
  challengeToken: z.string(),
  expiresAt: z.iso.datetime(),
  primaryAuthMethod: z.enum(['password', 'federated']),
  backupCodesRemaining: z.number().optional(),
}).meta({ id: 'AuthTotpChallenge' });
export const loginResponseSchema = z.union([oauthTokenSchema, browserSessionSchema, totpChallengeSchema]).meta({ id: 'AuthLoginResponse' });
export const authErrorSchema = z
  .object({
    error: z.union([
      z.string(),
      z.object({
        name: z.string(),
        message: z.string(),
        issues: z
          .array(
            z
              .object({ code: z.string(), path: z.array(z.union([z.string(), z.number()])), message: z.string() })
              .loose(),
          )
          .optional(),
      }),
      z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string()).optional()) }),
    ]),
    code: z.string().optional(),
    message: z.string().optional(),
    status: z.number().optional(),
    retryable: z.boolean().optional(),
    details: z.record(z.string(), z.unknown()).optional().describe('Error-code-specific challenge details.'),
  })
  .meta({ id: 'AuthHttpError' });
const credentialDescriptor = z.object({
  id: z.string(),
  type: z.literal('public-key'),
  transports: z.array(z.string()).optional(),
});
export const passkeyRequestOptionsSchema = z.object({
  challenge: z.string(),
  timeout: z.number().optional(),
  rpId: z.string().optional(),
  allowCredentials: z.array(credentialDescriptor).optional(),
  userVerification: z.enum(['required', 'preferred', 'discouraged']).optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
}).meta({ id: 'AuthPasskeyRequestOptions' });
export const passkeyCreationOptionsSchema = z.object({
  rp: z.object({ name: z.string(), id: z.string().optional() }),
  user: z.object({ id: z.string(), name: z.string(), displayName: z.string() }),
  challenge: z.string(),
  pubKeyCredParams: z.array(z.object({ type: z.literal('public-key'), alg: z.number() })),
  timeout: z.number().optional(),
  excludeCredentials: z.array(credentialDescriptor).optional(),
  authenticatorSelection: z
    .object({
      authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
      residentKey: z.enum(['discouraged', 'preferred', 'required']).optional(),
      requireResidentKey: z.boolean().optional(),
      userVerification: z.enum(['required', 'preferred', 'discouraged']).optional(),
    })
    .optional(),
  attestation: z.enum(['none', 'indirect', 'direct', 'enterprise']).optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
}).meta({ id: 'AuthPasskeyCreationOptions' });
const credentialBase = z.object({
  id: z.string(),
  rawId: z.string(),
  type: z.literal('public-key'),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  clientExtensionResults: z.record(z.string(), z.unknown()),
});
export const passkeyAuthenticationSchema = credentialBase.extend({
  response: z.object({
    clientDataJSON: z.string(),
    authenticatorData: z.string(),
    signature: z.string(),
    userHandle: z.string().optional(),
  }),
});
export const passkeyRegistrationSchema = credentialBase.extend({
  response: z.object({
    clientDataJSON: z.string(),
    attestationObject: z.string(),
    transports: z.array(z.string()).optional(),
    authenticatorData: z.string().optional(),
    publicKeyAlgorithm: z.number().optional(),
    publicKey: z.string().optional(),
  }),
});
export const passkeyChallengeSchema = z.object({
  challengeToken: z.string(),
  expiresAt: z.iso.datetime(),
  options: passkeyRequestOptionsSchema,
});
export const passkeyEnrollmentChallengeSchema = passkeyChallengeSchema.extend({
  options: passkeyCreationOptionsSchema,
});
export const adminOperationActionSchema = OperationAuthorizationRequestSchema.shape.action;
export const passkeyActionSchema = StartPasskeyStepUpRequestSchema.shape.action;
export const totpActionSchema = StartTotpStepUpRequestSchema.shape.action;
export const verificationSchema = z.object({
  verificationToken: z.string(),
  expiresAt: z.iso.datetime(),
  authenticatorId: z.string(),
});
export const selfServiceVerificationSchema = z.object({
  provider: StartSelfServiceVerificationRequestSchema.shape.provider,
  providerUserId: z.string(),
  verificationToken: z.string(),
  expiresAt: z.iso.datetime(),
});
export const humanReadSecurity: Array<Record<string, string[]>> = [
  { bearerAuth: [] },
  { browserSession: [] },
  { browserSessionDevelopment: [] },
];
export const humanWriteSecurity: Array<Record<string, string[]>> = [
  { bearerAuth: [] },
  { browserSession: [], csrfToken: [] },
  { browserSessionDevelopment: [], csrfToken: [] },
];
