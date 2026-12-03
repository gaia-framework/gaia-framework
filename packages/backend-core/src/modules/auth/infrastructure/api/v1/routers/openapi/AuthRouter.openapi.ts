import {
  GoogleChallengeRequestSchema,
  GoogleCompleteRequestSchema,
  GoogleNativeLinkRequestSchema,
  GoogleHostedLinkRequestSchema,
  GoogleRedirectRequestSchema,
} from '../../requests/GoogleAuthRequestSchemas.js';
import {
  StartSelfServiceVerificationRequestSchema,
  CompleteSelfServiceVerificationRequestSchema,
  StartPasskeyEnrollmentRequestSchema,
  CompletePasskeyEnrollmentRequestSchema,
  CreateHostedPasskeyAccountAccessRequestSchema,
  StartHostedPasskeyAccountAccessRequestSchema,
  CompleteHostedPasskeyAccountAccessRequestSchema,
  StartPasskeyStepUpRequestSchema,
  CompletePasskeyStepUpRequestSchema,
  DisableTotpRequestSchema,
  RegenerateTotpRecoveryCodesRequestSchema,
  StartPasskeyLoginRequestSchema,
  CompletePasskeyLoginRequestSchema,
  CompleteTotpLoginRequestSchema,
  CompleteTotpEnrollmentRequestSchema,
  StartTotpStepUpRequestSchema,
  CompleteTotpStepUpRequestSchema,
  ForgotPasswordRequestSchema,
} from '../../requests/AuthRequestSchemas.js';
import { AppleNativeLinkRequestSchema } from '../../requests/AppleNativeLinkRequestSchema.js';
import { WebSocketRenewalRequestSchema } from '../../requests/WebSocketRenewalRequestSchema.js';
import { withOperationExamples } from '../../../../../../../shared/http/openapi/contractExamples.js';
import { describeTrimmedNonblankText } from '../../../../../../../shared/http/openapi/normalizedTextHttpSchema.js';
import { authExamples } from './AuthExamples.openapi.js';
import { z } from 'zod';
import type { ZodOpenApiOperationObject } from 'zod-openapi';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../../shared/http/openapi/contractHelpers.js';
import { LoginRequestSchema } from '../../requests/LoginRequestSchema.js';
import { AppleSignInRequestSchema } from '../../requests/AppleSignInRequestSchema.js';
import { AppleCallbackRequestSchema } from '../../requests/AppleCallbackRequestSchema.js';
import { CreateIdentityLinkTokenRequestSchema } from '../../requests/CreateIdentityLinkTokenRequestSchema.js';
import { CompleteMsEntraLinkRequestSchema } from '../../requests/CompleteMsEntraLinkRequestSchema.js';
import { CreateExternalIdentityClaimTokenRequestSchema } from '../../requests/CreateExternalIdentityClaimTokenRequestSchema.js';
import { CreateExternalIdentityUnlinkTokenRequestSchema } from '../../requests/CreateExternalIdentityUnlinkTokenRequestSchema.js';
import { CompleteExternalIdentityClaimRequestSchema } from '../../requests/CompleteExternalIdentityClaimRequestSchema.js';
import { CompleteExternalIdentityUnlinkRequestSchema } from '../../requests/CompleteExternalIdentityUnlinkRequestSchema.js';
import { ExternalSessionExchangeRequestSchema } from '../../requests/ExternalSessionExchangeRequestSchema.js';
import {
  authErrorSchema,
  browserSessionSchema,
  humanReadSecurity,
  humanWriteSecurity,
  loginResponseSchema,
  passkeyActionSchema,
  passkeyAuthenticationSchema,
  passkeyChallengeSchema,
  passkeyEnrollmentChallengeSchema,
  passkeyRegistrationSchema,
  selfServiceVerificationSchema,
  sessionSummarySchema,
  totpActionSchema,
  totpChallengeSchema,
  verificationSchema,
} from './AuthSchemas.openapi.js';

const message = z.object({ message: z.string() });
const logoutInput = z.object({ refresh_token: z.string().optional() });
const providerLinked = z.object({
  linked: z.literal(true),
  provider: z.enum(['google', 'apple', 'msentra']),
  returnUri: z.string().optional(),
});
const hostedAction = CreateHostedPasskeyAccountAccessRequestSchema.shape.action;
// Controllers validate these envelopes; WebAuthn services verify the credential payloads.
const completePasskeyLoginInput = CompletePasskeyLoginRequestSchema.extend({ response: passkeyAuthenticationSchema });
const completePasskeyEnrollmentInput = CompletePasskeyEnrollmentRequestSchema.extend({
  response: passkeyRegistrationSchema,
});
const completeHostedPasskeyAccountAccessInput = CompleteHostedPasskeyAccountAccessRequestSchema.extend({
  response: z.union([passkeyRegistrationSchema, passkeyAuthenticationSchema]),
});
const completePasskeyStepUpInput = CompletePasskeyStepUpRequestSchema.extend({ response: passkeyAuthenticationSchema });
const errorDescriptions: Record<number, string> = {
  400: 'Invalid request fields, malformed provider proof, or expired one-time challenge.',
  401: 'Missing, expired or rejected authentication credentials.',
  403: 'The authenticated caller lacks required authority, trusted browser origin, CSRF proof or step-up assurance.',
  409: 'The requested identity or authenticator change conflicts with current account state.',
  429: 'Authentication attempt limit exceeded; retry after the applicable cooldown.',
  500: 'Unexpected authentication failure; internal details are not returned.',
  503: 'The required authentication provider or account service is unavailable.',
};
const errorExamples: Record<string, unknown> = {
  '400': { error: { formErrors: [], fieldErrors: { email: ['Invalid email address'] } } },
  '401': { error: 'Unauthorized' },
  '403': { error: 'step_up_required', code: 'assurance_required' },
  '503': { error: 'Authentication service is temporarily unavailable.', code: 'auth_service_unavailable' },
};
const errorResponses = Object.fromEntries(
  Object.entries(errorDescriptions).map(([status, description]) => [
    status,
    jsonResponse(authErrorSchema, description, errorExamples[status]),
  ]),
);
const hostedSessionDescription = 'Hosted Apple returns and self-hosted Windows or Android returns require an active initiating app session and a GAIA browser session cookie for the same user. A mismatch returns 403 account_access_session_mismatch. Include the corresponding platform in auth.clients.enabledNativeApps. Legacy Windows loopback actions use the one-time token without a browser account cookie.';
const hostedBrowserSecurity: ZodOpenApiOperationObject['security'] = [
  {},
  { browserSession: [] },
  { browserSessionDevelopment: [] },
];
const sessionMismatch = {
  error: 'Sign in to the same GAIA account in the browser and try again.',
  code: 'account_access_session_mismatch',
};
const browserClientHeader = {
  name: 'X-GAIA-Client',
  in: 'header' as const,
  schema: { type: 'string' as const, enum: ['gaia-web', 'gaia-admin-web'] },
  description:
    'Browser client ID; cookie sessions are issued only for a trusted browser origin with a recognized client.',
};
const authHeaders = {
  'Cache-Control': { schema: { type: 'string' as const, const: 'no-store' } },
  Pragma: { schema: { type: 'string' as const, const: 'no-cache' } },
};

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
    tags: ['Authentication'],
    security,
    ...(input ? { requestBody: jsonBody(input) } : {}),
    responses: {
      200: { ...jsonResponse(output, 'Successful authentication operation'), headers: authHeaders },
      ...errorResponses,
    },
  };
}

// Legacy token-only actions and session-bound hosted returns share these operations.
function hostedOperation(op: ZodOpenApiOperationObject, description: string): ZodOpenApiOperationObject {
  return {
    ...op,
    description: description + ' ' + hostedSessionDescription,
    responses: {
      ...op.responses,
      403: jsonResponse(
        authErrorSchema,
        errorDescriptions[403] + ' The hosted browser and app sessions must match.',
        sessionMismatch,
      ),
    },
  };
}

const federatedCallback: ZodOpenApiOperationObject = {
  operationId: 'authExternalProviderCallback',
  summary: 'Complete an external provider identity link',
  tags: ['Authentication'],
  security: [],
  parameters: [
    queryParameter('state', z.string(), 'Encoded one-time link state.', true),
    queryParameter('code', z.string()),
    queryParameter('error', z.string()),
  ],
  responses: {
    302: {
      description: 'Redirect to the allowlisted Account Access return URI',
      headers: { Location: { schema: { type: 'string' as const } } },
    },
    400: { description: 'Invalid or expired provider state', content: { 'text/html': { schema: z.string() } } },
  },
};

export const authHttpContract: HttpApiContract = withOperationExamples(
  {
    router: 'AuthRouter',
    tags: [
      {
        name: 'Authentication',
        description:
          'Login, browser sessions, authenticators and identity linking. Provider endpoints may be disabled by configuration. All responses use Cache-Control: no-store. Cookie-authenticated mutations require CSRF proof; provider callbacks have their own state/nonce validation.',
      },
    ],
    components: {
      securitySchemes: {
        msEntraAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Microsoft Entra access token verified against the deployment Microsoft identity policy.',
        },
        browserRefresh: {
          type: 'apiKey',
          in: 'cookie',
          name: '__Host-gaia_refresh',
          description:
            'HttpOnly refresh cookie; trusted Origin and X-GAIA-Client are also required. Development uses gaia_refresh.',
        },
        browserRefreshDevelopment: {
          type: 'apiKey',
          in: 'cookie',
          name: 'gaia_refresh',
          description:
            'Development HttpOnly refresh cookie; trusted Origin and X-GAIA-Client are also required. Production uses __Host-gaia_refresh.',
        },
      },
    },
    paths: {
      '/capabilities': {
        get: operation(
          'authGetCapabilities',
          'Get enabled authentication methods and account features',
          z.object({
            methods: z.object({
              email: z.object({ enabled: z.boolean() }),
              passkey: z.object({ enabled: z.boolean() }),
              microsoft: z.object({
                enabled: z.boolean(),
                authority: z.string(),
                organizationalAccounts: z.boolean(),
                personalAccounts: z.boolean(),
              }),
              apple: z.object({ enabled: z.boolean() }),
              google: z.object({
                enabled: z.boolean(),
                clientId: z.string().optional(),
                redirectUri: z.string().optional(),
                stateCookieDomain: z.string().optional(),
              }),
            }),
            features: z.object({
              accountEmailChange: z.object({ enabled: z.boolean() }),
              registrationEmailConfirmation: z.object({ enabled: z.boolean() }),
              passwordRecovery: z.object({ enabled: z.boolean() }),
            }),
          }),
          undefined,
          [],
        ),
      },
      '/login': {
        post: {
          ...operation(
            'authLoginWithEmail',
            'Sign in with email and password',
            loginResponseSchema,
            LoginRequestSchema,
            [],
          ),
          parameters: [browserClientHeader],
          description:
            'Requires email authentication to be enabled. Trusted browser clients receive HttpOnly cookies and a CSRF token; native clients receive OAuth tokens. An enrolled TOTP factor can return a challenge instead.',
        },
      },
      '/verify': {
        get: {
          ...operation(
            'authVerifyMicrosoftIdentity',
            'Sign in with a Microsoft Entra access token',
            loginResponseSchema,
            undefined,
            [{ msEntraAuth: [] }],
          ),
          parameters: [browserClientHeader],
          description:
            'Available when Microsoft authentication is enabled. Converts a verified Microsoft identity into a GAIA session.',
        },
      },
      '/link/msentra/verify': {
        post: hostedOperation(
          operation(
            'authCompleteMicrosoftIdentityLink',
            'Link a Microsoft Entra identity',
            providerLinked.extend({
              provider: z.literal('msentra'),
              outcome: z.enum(['linked', 'already_linked']).optional()
                .describe('Whether this request added Microsoft sign-in or confirmed an existing link to the same GAIA account.'),
            }),
            CompleteMsEntraLinkRequestSchema,
            [
              { msEntraAuth: [] },
              { msEntraAuth: [], browserSession: [] },
              { msEntraAuth: [], browserSessionDevelopment: [] },
            ],
          ),
          'Requires a Microsoft provider access token and the GAIA link token.',
        ),
      },
      '/self-service-verification/msentra/complete': {
        post: operation(
          'authCompleteMicrosoftSelfServiceVerification',
          'Complete Microsoft self-service verification',
          selfServiceVerificationSchema,
          CompleteSelfServiceVerificationRequestSchema,
          [{ msEntraAuth: [] }],
        ),
      },
      '/google/challenges': {
        post: {
          ...operation(
            'authCreateGoogleChallenge',
            'Create a Google sign-in or account action challenge',
            z.object({ challengeToken: z.string(), nonce: z.string(), expiresAt: z.iso.datetime() }),
            GoogleChallengeRequestSchema,
            [{}, ...humanWriteSecurity],
          ),
          parameters: [browserClientHeader],
          description:
            'Login is public and requires trusted Origin. identity_link and self_service_verification require a human session. Google authentication must be enabled.',
          responses: {
            201: jsonResponse(
              z.object({ challengeToken: z.string(), nonce: z.string(), expiresAt: z.iso.datetime() }),
              'Google challenge',
            ),
            ...errorResponses,
          },
        },
      },
      '/google/complete': {
        post: {
          ...operation(
            'authCompleteGoogleChallenge',
            'Complete Google authentication or account verification',
            z.union([browserSessionSchema, totpChallengeSchema, providerLinked, selfServiceVerificationSchema]),
            GoogleCompleteRequestSchema,
            [{}, ...humanWriteSecurity],
          ),
          parameters: [browserClientHeader],
          description:
            'Login is public and requires trusted Origin. Other purposes require an authenticated human session. Browser login returns cookies rather than token strings.',
        },
      },
      '/google/redirect': {
        post: {
          operationId: 'authCompleteGoogleRedirect',
          summary: 'Receive the Google Identity Services redirect',
          tags: ['Authentication'],
          security: [],
          description:
            'Validates Google double-submit g_csrf_token against its cookie and state challenge/nonce, then stores a one-time result cookie. Always redirects to the configured completion page, including authentication failures.',
          requestBody: {
            required: true,
            content: {
              'application/x-www-form-urlencoded': {
                schema: GoogleRedirectRequestSchema,
              },
            },
          },
          responses: {
            303: {
              description: 'Redirect to Google completion page with one-time result cookie',
              headers: {
                Location: { schema: { type: 'string' as const } },
                'Set-Cookie': { schema: { type: 'string' } },
              },
            },
            429: errorResponses[429],
          },
        },
      },
      '/google/redirect-result': {
        post: {
          ...operation(
            'authConsumeGoogleRedirectResult',
            'Consume a one-time Google redirect result',
            z.discriminatedUnion('kind', [
              z.object({ kind: z.literal('success') }),
              z.object({ kind: z.literal('totp'), challenge: totpChallengeSchema }),
              z.object({ kind: z.literal('error'), code: z.string(), message: z.string() }),
            ]),
            undefined,
            [],
          ),
          description:
            'Requires a trusted browser Origin and the one-time redirect result cookie. The cookie is consumed and cleared.',
        },
      },
      '/google/native-link/complete': {
        post: operation(
          'authCompleteGoogleNativeLink',
          'Link a Google native identity',
          providerLinked,
          GoogleNativeLinkRequestSchema,
          humanWriteSecurity,
        ),
      },
      '/google/hosted-link/complete': {
        post: hostedOperation(operation(
          'authCompleteGoogleHostedLink',
          'Complete a hosted Google identity link',
          providerLinked,
          GoogleHostedLinkRequestSchema,
          hostedBrowserSecurity,
        ), 'Requires the one-time link token, Google credential, nonce and a trusted browser origin.'),
      },
      '/apple': {
        post: {
          ...operation(
            'authLoginWithApple',
            'Sign in with an Apple identity token',
            loginResponseSchema,
            AppleSignInRequestSchema,
            [],
          ),
          parameters: [browserClientHeader],
          description: 'Available when Apple authentication is enabled.',
        },
      },
      '/apple/native-link/complete': {
        post: operation(
          'authCompleteAppleNativeLink',
          'Link an Apple native identity',
          providerLinked,
          AppleNativeLinkRequestSchema.extend({
            name: describeTrimmedNonblankText(AppleNativeLinkRequestSchema.shape.name),
          }),
          humanWriteSecurity,
        ),
      },
      '/apple/authorize': {
        get: {
          operationId: 'authAuthorizeApple',
          summary: 'Start browser Apple authentication',
          tags: ['Authentication'],
          security: [],
          parameters: [
            queryParameter('redirect_uri', z.string(), 'Must match the configured allowlist.', true),
            queryParameter('link_token', z.string()),
            queryParameter('client_id', z.enum(['gaia-web', 'gaia-admin-web'])),
          ],
          responses: {
            302: { description: 'Redirect to Apple', headers: { Location: { schema: { type: 'string' as const } } } },
            ...errorResponses,
          },
        },
      },
      '/apple/callback': {
        post: {
          operationId: 'authHandleAppleCallback',
          summary: 'Receive an Apple authorization response',
          tags: ['Authentication'],
          security: [],
          description:
            'Available when Apple authentication is enabled. Apple submits a form to the configured callback. For native identity linking, a same-origin continuation can restore the browser session. GAIA checks the browser account and initiating app session before exchanging a code.',
          requestBody: {
            required: true,
            content: {
              'application/x-www-form-urlencoded': {
                schema: AppleCallbackRequestSchema.meta({
                  override: {
                    anyOf: [
                      { required: ['code'] },
                      { required: ['error'], properties: { error: { minLength: 1 } } },
                    ],
                  },
                }),
              },
            },
          },
          responses: {
            302: {
              description: 'Redirect to the validated client callback',
              headers: { Location: { schema: { type: 'string' as const } } },
            },
            200: {
              description:
                'JSON sign-in result or a hosted native Account Access linking page. The continuation form posts automatically for Apple-origin returns (continueLink=auto), or manually (continueLink=1). After a verified automatic continuation or a manual continuation requiring cross-origin browser navigation, the result page opens the bound app callback and offers the same link if a tap is needed.',
              headers: {
                'Cache-Control': { schema: { type: 'string', examples: ['no-store'] } },
                'Referrer-Policy': { schema: { type: 'string', examples: ['same-origin', 'no-referrer'] } },
                'Content-Security-Policy': {
                  description:
                    'The HTML pages allow their hashed styles and any page-specific hashed script. Only the continuation can submit a form.',
                  schema: { type: 'string' },
                },
              },
              content: {
                'application/json': { schema: loginResponseSchema },
                'text/html': {
                  schema: z.string(),
                  example:
                    '<form method="post"><input type="hidden" name="code" value="example"><input type="hidden" name="state" value="example"><input type="hidden" name="continueLink" value="1"><button type="submit">Link Apple account</button></form>',
                },
              },
            },
            ...errorResponses,
            403: {
              description:
                'Browser or initiating app session mismatch, or request rejected by origin policy.',
              headers: {
                'Cache-Control': { schema: { type: 'string', examples: ['no-store'] } },
                'Referrer-Policy': { schema: { type: 'string', examples: ['no-referrer'] } },
                'Content-Security-Policy': {
                  description:
                    'The HTML recovery page allows only its hashed inline stylesheet and disables forms.',
                  schema: { type: 'string' },
                },
              },
              content: {
                'application/json': { schema: authErrorSchema },
                'text/html': {
                  schema: z.string(),
                  example:
                    '<h1>Check your GAIA account</h1><p>Close this window, sign in to the same GAIA account in your browser, then start linking again from Account Access.</p>',
                },
              },
            },
            400: {
              description: 'Invalid callback fields, state, or missing authorization code',
              content: { 'application/json': { schema: authErrorSchema }, 'text/html': { schema: z.string() } },
            },
            500: {
              description: 'Apple callback failed before a trusted redirect could be returned',
              content: { 'text/html': { schema: z.string(), example: 'Internal server error' } },
            },
          },
        },
      },
      '/passkeys/login/start': {
        post: {
          ...operation(
            'authStartPasskeyLogin',
            'Start passkey sign-in',
            passkeyChallengeSchema,
            StartPasskeyLoginRequestSchema,
            [],
          ),
          requestBody: { ...jsonBody(StartPasskeyLoginRequestSchema), required: false },
        },
      },
      '/passkeys/login/complete': {
        post: {
          ...operation(
            'authCompletePasskeyLogin',
            'Complete passkey sign-in',
            loginResponseSchema,
            completePasskeyLoginInput,
            [],
          ),
          parameters: [browserClientHeader],
        },
      },
      '/totp/login/complete': {
        post: {
          ...operation(
            'authCompleteTotpLogin',
            'Complete a TOTP sign-in challenge',
            loginResponseSchema,
            CompleteTotpLoginRequestSchema,
            [],
          ),
          parameters: [browserClientHeader],
        },
      },
      '/logout': {
        post: {
          ...operation('authLogout', 'Revoke the refresh token and clear browser cookies', message, logoutInput, [
            {},
            ...writeSecurity,
          ]),
          requestBody: { ...jsonBody(logoutInput), required: false },
          description:
            'Uses the refresh cookie first, then optional refresh_token in the body. Missing or expired access credentials are permitted; cookie mutations still validate Origin and CSRF.',
        },
      },
      '/session/refresh': {
        post: {
          ...operation(
            'authRefreshBrowserSession',
            'Rotate browser access and refresh cookies',
            browserSessionSchema,
            undefined,
            [{ browserRefresh: [] }, { browserRefreshDevelopment: [] }],
          ),
          parameters: [{ ...browserClientHeader, required: true }],
          description:
            'Requires the HttpOnly refresh cookie, a trusted Origin and recognized X-GAIA-Client. Returns a fresh session CSRF token.',
        },
      },
      '/websocket/renewal': {
        post: {
          ...operation(
            'authIssueWebsocketRenewal',
            'Exchange a socket challenge after refreshing a human session',
            z.object({ grant: z.string(), expiresAt: z.number().describe('Unix epoch milliseconds.') }),
            WebSocketRenewalRequestSchema,
            humanWriteSecurity,
          ),
          responses: {
            200: jsonResponse(z.object({ grant: z.string(), expiresAt: z.number() }), 'Connection-bound renewal grant'),
            ...errorResponses,
            404: jsonResponse(authErrorSchema, 'Renewal controller unavailable'),
          },
        },
      },
      '/session': {
        get: operation(
          'authGetCurrentSession',
          'Get the active session and CSRF token',
          browserSessionSchema.extend({ expiresIn: z.number().optional() }),
          undefined,
          humanReadSecurity,
        ),
      },
      '/sessions': {
        get: operation(
          'authListSessions',
          'List your authorization sessions',
          z.object({ sessions: z.array(sessionSummarySchema) }),
          undefined,
          humanReadSecurity,
        ),
      },
      '/sessions/{sessionId}': {
        delete: {
          operationId: 'authRevokeSession',
          summary: 'Revoke one authorization session',
          tags: ['Authentication'],
          security: humanWriteSecurity,
          parameters: [pathParameter('sessionId')],
          responses: {
            204: { description: 'Session revoked' },
            404: { description: 'Session not found; empty body' },
            ...errorResponses,
          },
        },
      },
      '/sessions/revoke-others': {
        post: operation(
          'authRevokeOtherSessions',
          'Revoke all sessions except the current session',
          z.object({ revoked: z.number() }),
          undefined,
          humanWriteSecurity,
        ),
      },
      '/sessions/revoke-all': {
        post: {
          ...operation(
            'authRevokeAllSessions',
            'Revoke all your authorization sessions',
            z.object({ revoked: z.number() }),
            undefined,
            humanWriteSecurity,
          ),
          description: 'Requires an elevated or phishing-resistant session and clears browser cookies.',
        },
      },
      '/confirm': {
        get: {
          operationId: 'authConfirmEmail',
          summary: 'Confirm an email address',
          tags: ['Authentication'],
          security: [],
          parameters: [queryParameter('token', z.string(), undefined, true)],
          responses: {
            200: { description: 'Email confirmed', content: { 'text/html': { schema: z.string() } } },
            ...errorResponses,
          },
        },
      },
      '/forgot-password': {
        post: operation(
          'authRequestPasswordReset',
          'Request a password reset email',
          message,
          ForgotPasswordRequestSchema,
          [],
        ),
      },
      '/reset-password': {
        post: operation(
          'authResetPassword',
          'Reset a password using an email token',
          message,
          z.object({ token: z.string().min(1), password: z.string().min(1) }),
          [],
        ),
      },
      '/self-service-verification/start': {
        post: operation(
          'authStartSelfServiceVerification',
          'Start federated account verification',
          z.object({
            provider: z.enum(['msentra', 'apple', 'google']),
            challengeToken: z.string(),
            expiresAt: z.iso.datetime(),
            authorizationUrl: z.string().optional(),
          }),
          StartSelfServiceVerificationRequestSchema,
        ),
      },
      '/totp/status': {
        get: operation(
          'authGetTotpStatus',
          'Get TOTP enrollment status',
          z.object({
            enabled: z.boolean(),
            enrolled: z.boolean(),
            authenticatorId: z.string().optional(),
            createdAt: z.iso.datetime().optional(),
            verifiedAt: z.iso.datetime().optional(),
            backupCodesEnabled: z.boolean(),
            backupCodesRemaining: z.number(),
          }),
          undefined,
          readSecurity,
        ),
      },
      '/totp/enrollment/start': {
        post: operation(
          'authStartTotpEnrollment',
          'Start TOTP enrollment',
          z.object({
            challengeToken: z.string(),
            expiresAt: z.iso.datetime(),
            secret: z.string(),
            issuer: z.string(),
            accountName: z.string(),
            otpauthUri: z.string(),
            algorithm: z.enum(['SHA1', 'SHA256', 'SHA512']),
            digits: z.number(),
            periodSeconds: z.number(),
          }),
          undefined,
          humanWriteSecurity,
        ),
      },
      '/totp/enrollment/complete': {
        post: operation(
          'authCompleteTotpEnrollment',
          'Complete TOTP enrollment and receive recovery codes',
          z.object({
            authenticatorId: z.string(),
            createdAt: z.iso.datetime(),
            verifiedAt: z.iso.datetime(),
            recoveryCodes: z.array(z.string()),
          }),
          CompleteTotpEnrollmentRequestSchema,
        ),
      },
      '/totp': {
        delete: {
          operationId: 'authDisableTotp',
          summary: 'Disable your TOTP authenticator',
          tags: ['Authentication'],
          security: humanWriteSecurity,
          parameters: [DisableTotpRequestSchema.shape.passkeyVerificationToken.meta({
            param: {
              name: 'X-Passkey-Verification-Token',
              in: 'header',
              required: false,
              description: 'One-time passkey verification for totp_disable, required when the session does not satisfy the assurance policy.',
              example: 'synthetic-totp-verification-token',
            },
          })],
          responses: { 204: { description: 'TOTP disabled' }, ...errorResponses },
        },
      },
      '/totp/recovery-codes/regenerate': {
        post: {
          ...operation(
            'authRegenerateTotpRecoveryCodes',
            'Replace TOTP recovery codes',
            z.object({ recoveryCodes: z.array(z.string()) }),
            RegenerateTotpRecoveryCodesRequestSchema,
            humanWriteSecurity,
          ),
          requestBody: { ...jsonBody(RegenerateTotpRecoveryCodesRequestSchema), required: false },
        },
      },
      '/passkeys/enrollment/start': {
        post: operation(
          'authStartPasskeyEnrollment',
          'Start passkey registration',
          passkeyEnrollmentChallengeSchema,
          StartPasskeyEnrollmentRequestSchema.extend({
            nickname: describeTrimmedNonblankText(StartPasskeyEnrollmentRequestSchema.shape.nickname),
          }),
        ),
      },
      '/passkeys/enrollment/complete': {
        post: operation(
          'authCompletePasskeyEnrollment',
          'Complete passkey registration',
          z.object({
            id: z.string(),
            type: z.string(),
            nickname: z.string().optional(),
            vendorName: z.string().optional(),
            authenticatorName: z.string().optional(),
            providerIcon: z.string().optional(),
            providerLogoLight: z.string().optional(),
            providerLogoDark: z.string().optional(),
            deviceType: z.string().optional(),
            backedUp: z.boolean().optional(),
            transports: z.array(z.string()).optional(),
            createdAt: z.iso.datetime(),
            lastUsedAt: z.iso.datetime().optional(),
          }),
          completePasskeyEnrollmentInput,
        ),
      },
      '/passkeys/account-access/actions': {
        post: operation(
          'authCreateHostedPasskeyAccountAccess',
          'Create hosted passkey Account Access',
          z.object({
            action: hostedAction,
            actionToken: z.string(),
            authorizationUrl: z.string(),
            expiresAt: z.iso.datetime(),
          }),
          CreateHostedPasskeyAccountAccessRequestSchema.extend({
            nickname: describeTrimmedNonblankText(
              CreateHostedPasskeyAccountAccessRequestSchema.shape.nickname,
            ),
          }),
          humanWriteSecurity,
        ),
      },
      '/passkeys/account-access/start': {
        post: hostedOperation(
          operation(
            'authStartHostedPasskeyAccountAccess',
            'Start an authorized hosted passkey action',
            z.union([
              passkeyEnrollmentChallengeSchema,
              passkeyChallengeSchema.extend({ action: passkeyActionSchema }),
            ]),
            StartHostedPasskeyAccountAccessRequestSchema.extend({
              nickname: describeTrimmedNonblankText(
                StartHostedPasskeyAccountAccessRequestSchema.shape.nickname,
              ),
            }),
            hostedBrowserSecurity,
          ),
          'Requires the one-time passkey action token.',
        ),
      },
      '/passkeys/account-access/complete': {
        post: hostedOperation(
          operation(
            'authCompleteHostedPasskeyAccountAccess',
            'Complete an authorized hosted passkey action',
            z.object({ action: hostedAction, returnUri: z.string() }),
            completeHostedPasskeyAccountAccessInput,
            hostedBrowserSecurity,
          ),
          'Requires the one-time passkey action token.',
        ),
      },
      '/totp/step-up/start': {
        post: operation(
          'authStartTotpStepUp',
          'Start TOTP step-up verification',
          z.object({
            action: totpActionSchema,
            challengeToken: z.string(),
            expiresAt: z.iso.datetime(),
            backupCodesRemaining: z.number().optional(),
          }),
          StartTotpStepUpRequestSchema,
        ),
      },
      '/totp/step-up/complete': {
        post: operation(
          'authCompleteTotpStepUp',
          'Complete TOTP or recovery-code step-up verification',
          verificationSchema.extend({ action: totpActionSchema, method: z.enum(['totp', 'backup_code']) }),
          CompleteTotpStepUpRequestSchema,
        ),
      },
      '/passkeys/step-up/start': {
        post: operation(
          'authStartPasskeyStepUp',
          'Start phishing-resistant step-up verification',
          passkeyChallengeSchema.extend({ action: passkeyActionSchema }),
          StartPasskeyStepUpRequestSchema,
        ),
      },
      '/passkeys/step-up/complete': {
        post: operation(
          'authCompletePasskeyStepUp',
          'Complete phishing-resistant step-up verification',
          verificationSchema.extend({ action: passkeyActionSchema }),
          completePasskeyStepUpInput,
        ),
      },
      '/link-tokens': {
        post: operation(
          'authCreateIdentityLinkToken',
          'Start linking a sign-in identity',
          z.union([
            z.object({
              flow: z.literal('native_credential'),
              provider: z.enum(['msentra', 'apple', 'google']),
              linkToken: z.string(),
              expiresAt: z.iso.datetime(),
            }),
            z.object({
              flow: z.enum(['provider_redirect', 'hosted_provider']),
              provider: z.enum(['msentra', 'apple', 'google', 'discord', 'slack', 'telegram']),
              authorizationUrl: z.string(),
              expiresAt: z.iso.datetime(),
            }),
          ]),
          CreateIdentityLinkTokenRequestSchema,
          humanWriteSecurity,
        ),
      },
      '/external-session-exchanges': {
        post: {
          ...operation(
            'authExchangeExternalUserSession',
            'Exchange a bot-linked external identity for a short-lived delegated session',
            z.discriminatedUnion('linked', [
              z.object({ linked: z.literal(false) }),
              z.object({
                linked: z.literal(true),
                user: z.object({ id: z.string() }),
                access_token: z.string(),
                token_type: z.literal('bearer'),
                expires_in: z.literal(900),
              }),
            ]),
            ExternalSessionExchangeRequestSchema.extend({
              providerUserId: describeTrimmedNonblankText(ExternalSessionExchangeRequestSchema.shape.providerUserId),
            }),
            [{ apiKeyAuth: [] }],
          ),
          description:
            'Requires a scoped bot API key with bot:exchange-external-user capability. The delegated access token has a 15-minute lifetime and no refresh token.',
        },
      },
      '/external-link-tokens': {
        post: {
          ...operation(
            'authCreateExternalIdentityClaim',
            'Create a one-time external-identity claim token',
            z.object({
              provider: z.string(),
              claimToken: z.string(),
              expiresAt: z.iso.datetime(),
              claimUrl: z.string(),
            }),
            CreateExternalIdentityClaimTokenRequestSchema,
          ),
          description: 'Requires a human session or a scoped bot API key with bot:create-link-token capability.',
        },
      },
      '/external-links/complete': {
        post: operation(
          'authCompleteExternalIdentityClaim',
          'Claim an external identity for your account',
          message,
          CompleteExternalIdentityClaimRequestSchema,
        ),
      },
      '/external-unlink-tokens': {
        post: {
          ...operation(
            'authCreateExternalIdentityUnlink',
            'Create a one-time external-identity unlink token',
            z.object({
              provider: z.string(),
              unlinkToken: z.string(),
              expiresAt: z.iso.datetime(),
              unlinkUrl: z.string(),
            }),
            CreateExternalIdentityUnlinkTokenRequestSchema,
          ),
          description: 'Requires a human session or scoped bot API key with bot:create-unlink-token capability.',
        },
      },
      '/external-unlinks/complete': {
        post: operation(
          'authCompleteExternalIdentityUnlink',
          'Unlink an external identity from your account',
          message,
          CompleteExternalIdentityUnlinkRequestSchema,
        ),
      },
      '/discord/callback': { get: { ...federatedCallback, operationId: 'authCompleteDiscordLink' } },
      '/slack/callback': { get: { ...federatedCallback, operationId: 'authCompleteSlackLink' } },
      '/telegram/callback': { get: { ...federatedCallback, operationId: 'authCompleteTelegramLink' } },
    },
  },
  authExamples,
);
