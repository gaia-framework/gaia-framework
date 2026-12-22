import { z } from 'zod';
import type { ZodOpenApiOperationObject, ZodOpenApiPathsObject } from 'zod-openapi';
import type { HttpApiContract } from '../../../../../shared/http/openapi/HttpApiContract.js';
import { jsonBody, jsonResponse, pathParameter, queryParameter, readSecurity, writeSecurity } from '../../../../../shared/http/openapi/contractHelpers.js';
import {
  googleOAuthStartSchema,
  microsoftOAuthStartSchema,
  googleCapabilitiesUpdateSchema,
  microsoftCapabilitiesUpdateSchema,
  googleServiceSchema,
  microsoftServiceSchema,
  integrationAccountIdSchema,
  integrationDefaultSchema,
  preferredCalendarSchema,
  workspaceOAuthCallbackSchema,
} from '../requests/WorkspaceIntegrationRequestSchemas.js';
import { workspaceFailureResponses } from './WorkspaceIntegrationResponses.js';

const accountFields = {
  providerAccountId: z.string(),
  providerAccountUsername: z.string(),
  email: z.string().optional(),
  displayName: z.string().optional(),
  reconnectRequired: z.boolean(),
  status: z.enum(['connected', 'reconnect_required']),
  preferredCalendarId: z.string().optional(),
  deskPermissions: z.object({
    granted: z.array(z.string()), enabled: z.array(z.string()), missing: z.array(z.string()),
    isDefaultFor: z.array(z.string()),
  }).optional(),
};

const googleAccount = z.object({
  ...accountFields,
  provider: z.literal('google'),
  grantedCapabilities: z.array(z.enum(['gmail.read', 'gmail.send', 'drive.read', 'calendar.read', 'calendar.write'])),
  enabledCapabilities: z.array(z.enum(['gmail.read', 'gmail.send', 'drive.read', 'calendar.read', 'calendar.write'])),
  missingCapabilities: z.array(z.enum(['gmail.read', 'gmail.send', 'drive.read', 'calendar.read', 'calendar.write'])),
  isDefaultFor: z.array(googleServiceSchema.exclude(['contacts'])),
  revocationPending: z.boolean().optional(),
}).meta({ id: 'GoogleIntegrationAccount' });

const microsoftAccount = z.object({
  ...accountFields,
  provider: z.literal('microsoft'),
  tenantId: z.string(),
  accountKind: z.enum(['personal', 'organization']),
  grantedCapabilities: z.array(z.enum(['outlook.read', 'outlook.send', 'onedrive.read', 'calendar.read', 'calendar.write'])),
  enabledCapabilities: z.array(z.enum(['outlook.read', 'outlook.send', 'onedrive.read', 'calendar.read', 'calendar.write'])),
  missingCapabilities: z.array(z.enum(['outlook.read', 'outlook.send', 'onedrive.read', 'calendar.read', 'calendar.write'])),
  isDefaultFor: z.array(microsoftServiceSchema.exclude(['contacts'])),
}).meta({ id: 'MicrosoftIntegrationAccount' });

const calendarSummary = z.object({
  id: z.string(),
  name: z.string(),
  timeZone: z.string().optional(),
  primary: z.boolean(),
  canWrite: z.boolean(),
}).meta({ id: 'IntegrationCalendarSummary' });

const success = z.object({ success: z.literal(true) });
const error = z.object({ error: z.string(), code: z.string().optional(), details: z.unknown().optional() });
const privateHeaders = {
  'Cache-Control': { schema: { type: 'string' as const, enum: ['no-store'] }, description: 'Do not cache private integration responses.' },
  'Referrer-Policy': { schema: { type: 'string' as const, enum: ['no-referrer'] } },
};

interface ProviderContract {
  provider: 'google' | 'microsoft';
  router: string;
  account: z.ZodType;
  services: typeof googleServiceSchema | typeof microsoftServiceSchema;
  start: z.ZodType;
  update: z.ZodType;
  readCapability: 'drive.read' | 'onedrive.read';
}

function workspaceContract(config: ProviderContract): HttpApiContract {
  const { provider } = config;
  const accountId = pathParameter('id', integrationAccountIdSchema);
  const transactionId = pathParameter('txnId', integrationAccountIdSchema);
  const prefix = `/${provider}`;
  const sampleAccount = {
    provider,
    providerAccountId: 'account-example',
    providerAccountUsername: 'owner@example.test',
    email: 'owner@example.test',
    grantedCapabilities: [config.readCapability],
    enabledCapabilities: [config.readCapability],
    missingCapabilities: [],
    reconnectRequired: false,
    status: 'connected',
    isDefaultFor: [],
    ...(provider === 'microsoft' ? { tenantId: 'tenant-example', accountKind: 'organization' } : { revocationPending: false }),
  };
  const description = `Provider authorization and tool access are controlled by integrations.${provider}.enabled. Existing account and transaction state may remain visible while disabled. Accounts, transactions and temporary downloads are scoped to the authenticated GAIA user. Cookie-session writes require CSRF. OAuth grants are independent of GAIA sign-in. Credentials are never returned.`;
  const operation = (
    name: string,
    summary: string,
    schema: z.ZodType,
    example: unknown,
    write = false,
  ): ZodOpenApiOperationObject => ({
    operationId: `${provider}Integrations${name}`,
    summary,
    description,
    tags: ['Integrations'],
    security: write ? writeSecurity : readSecurity,
    responses: {
      200: { ...jsonResponse(schema, summary, example), headers: privateHeaders },
      ...workspaceFailureResponses(provider),
    },
  });
  const paths: ZodOpenApiPathsObject = {
    [`${prefix}/oauth/start`]: {
      post: {
        ...operation('StartOAuth', 'Start or reconnect a provider-bound OAuth transaction', z.object({ txnId: z.string(), url: z.string() }),
          { txnId: 'transaction-example', url: 'https://provider.example.test/authorize?state=synthetic-state' }, true),
        requestBody: jsonBody(
          config.start,
          { capabilities: [config.readCapability], redirectUri: 'https://app.example.test/settings/integrations' }
        ),
      }
    },
    [`${prefix}/oauth/transactions/{txnId}`]: {
      get: {
        ...operation('GetTransaction', 'Verify the current user’s OAuth transaction result', z.object({
          txnId: z.string(), provider: z.literal(provider), status: z.enum(['pending', 'connected', 'failed']),
          providerAccountId: z.string().optional(), error: z.string().optional(),
        }), { txnId: 'transaction-example', provider, status: 'connected', providerAccountId: 'account-example' }),
        parameters: [transactionId],
      }
    },
    [`${prefix}/accounts`]: {
      get: operation('ListAccounts', 'List accounts, enabled/granted permissions and service defaults', z.object({
        accounts: z.array(config.account), defaults: z.partialRecord(
          provider === 'google' ? googleServiceSchema.exclude(['contacts']) : microsoftServiceSchema.exclude(['contacts']), z.string(),
        ),
      }), { accounts: [sampleAccount], defaults: {} })
    },
    [`${prefix}/accounts/{id}`]: {
      patch: {
        ...operation('SetCapabilities', 'Change locally enabled capabilities without granting new provider permissions', z.object({ account: config.account }),
          { account: sampleAccount }, true),
        parameters: [accountId],
        description: 'Use capabilityVersion 2 with the full enabled list to add or remove Desk permissions. Omitting it preserves existing Desk permissions and rejects new ones.',
        requestBody: jsonBody(config.update, { enabledCapabilities: [config.readCapability] }),
      },
      delete: {
        ...operation(
          'Disconnect',
          provider === 'google' ? 'Revoke Google project authorization and disconnect this account' : 'Remove this account’s GAIA access and encrypted MSAL cache',
          success,
          { success: true },
          true
        ),
        description: `${description} ${provider === 'google'
          ? 'Revocation can affect this Google identity across OAuth clients in the same project. A pending revocation can require retry. It does not delete provider files or retained conversation history.'
          : 'Local disconnect does not claim to revoke all Microsoft consent grants. It does not delete provider files or retained conversation history.'}`,
        parameters: [accountId],
      },
    },
    [`${prefix}/defaults/{service}`]: {
      put: {
        ...operation('SetDefault', 'Choose a separate default account for the selected service', success, { success: true }, true),
        parameters: [pathParameter('service', config.services)],
        requestBody: jsonBody(integrationDefaultSchema, { providerAccountId: 'account-example' }),
      }
    },
    [`${prefix}/accounts/{id}/calendars`]: {
      get: {
        ...operation('ListCalendars', 'List up to 50 accessible calendars for an explicitly selected account', z.object({
          provider: z.literal(provider), providerAccountId: z.string(), calendars: z.array(calendarSummary).max(50),
          preferredCalendarId: z.string().optional(), nextPageToken: z.string().optional(),
          incomplete: z.literal(true).optional(), notice: z.string().optional(),
        }), {
          provider,
          providerAccountId: 'account-example',
          calendars: [{ id: 'calendar-example', name: 'Synthetic calendar', primary: true, canWrite: true, timeZone: 'UTC' }]
        }),
        description: `${description} Requires enabled, granted Calendar read or write access. Use the returned continuation without modifying it. ${provider === 'google'
          ? 'Google page tokens are limited to 2,048 UTF-16 code units; an empty token starts the first page.'
          : 'Microsoft continuation URLs are limited to 8,192 UTF-16 code units and must target https://graph.microsoft.com/v1.0/me/calendars without credentials or a fragment. Empty tokens are invalid.'}`,
        parameters: [
          accountId,
          queryParameter('pageToken', z.string(), 'Opaque provider-bound continuation returned by the previous page.')
        ],
      }
    },
    [`${prefix}/accounts/{id}/default-calendar`]: {
      put: {
        ...operation('SetPreferredCalendar', 'Choose the account’s preferred accessible calendar', provider === 'google'
          ? z.object({ calendarId: z.string() }) : z.object({ success: z.literal(true), calendarId: z.string() }),
          { ...(provider === 'microsoft' ? { success: true } : {}), calendarId: 'calendar-example' }, true),
        description: `${description} Requires enabled, granted Calendar read or write access and verifies the selected calendar is accessible. Choosing a preference does not grant write permission; each later event operation checks its own permissions. ${provider === 'google'
          ? 'Calendar IDs cannot contain control characters.'
          : 'Calendar IDs cannot contain spaces or control characters.'}`,
        parameters: [accountId], requestBody: jsonBody(preferredCalendarSchema, { calendarId: 'calendar-example' }),
      }
    },
    [`${prefix}/downloads/{id}`]: {
      get: {
        ...operation('Download', 'Download an owner-scoped temporary attachment or file', z.string(), undefined),
        description: `${description} References expire after one hour. Access is rechecked and the current bytes must match the saved reference; changed content returns 409. Provider resources over the 10 MiB bound return 413. Bytes are attachments, never provider bearer credentials or preauthenticated URLs.`,
        parameters: [accountId],
        responses: {
          ...operation('Download', 'Download a temporary file', z.string(), undefined).responses,
          200: {
            description: 'Original downloaded or exported bytes.',
            content: { 'application/octet-stream': { schema: z.string().meta({ format: 'binary' }), example: 'Synthetic file bytes' } },
            headers: {
              ...privateHeaders,
              'X-Content-Type-Options': { schema: { type: 'string', enum: ['nosniff'] } },
              'Content-Disposition': { schema: { type: 'string' }, description: 'Attachment with an RFC 5987 UTF-8 filename.' },
              'Access-Control-Expose-Headers': { schema: { type: 'string', enum: ['Content-Disposition'] } },
            }
          },
        },
      }
    },
    [`${prefix}/oauth/callback`]: {
      get: {
        operationId: `${provider}IntegrationsCallback`,
        summary: 'Complete the one-time provider-bound authorization and redirect',
        description: `${description} Public provider callback validates one-time server state and PKCE. After valid state is consumed, both successful consent and a failed connection redirect with integrationTxnId, integrationProvider and integrationStatus (connected or failed). Clients must verify the opaque transaction through authenticated state instead of trusting the redirect status. Invalid or expired state returns an HTTP error without redirecting.`,
        tags: ['Integrations'],
        security: [],
        parameters: Object.entries(workspaceOAuthCallbackSchema.shape).map(([name, schema]) => queryParameter(name, schema, undefined, name === 'state')),
        responses: {
          302: {
            description: 'Allowlisted client return destination with opaque transaction reference.',
            headers: {
              ...privateHeaders,
              Location: {
                schema: { type: 'string' },
                example: `https://app.example.test/settings/integrations?integrationTxnId=transaction-example&integrationProvider=${provider}&integrationStatus=connected`,
              },
            }
          },
          400: jsonResponse(
            error,
            'Invalid, expired, replayed or wrong-provider state.',
            { error: 'Invalid authorization state.', code: `${provider}_invalid_state` }
          ),
          404: jsonResponse(error, 'Integration is disabled.', { error: 'Integration unavailable.' }),
          429: jsonResponse(
            error,
            'Callback rate limit exceeded.',
            { error: 'Too many OAuth callback requests from this IP, please try again later.' }
          ),
          500: jsonResponse(
            error,
            'Sanitized internal callback failure.',
            { error: 'Integration request failed.', code: `${provider}_internal_error` }
          ),
        },
      }
    },
  };

  return { router: config.router, paths };
}

export const workspaceIntegrationHttpContracts = [
  workspaceContract({
    provider: 'google', router: 'GoogleIntegrationsController', account: googleAccount,
    services: googleServiceSchema, start: googleOAuthStartSchema.extend({
      capabilities: googleOAuthStartSchema.shape.capabilities.meta({ override: { minItems: 1 } }),
    }), update: googleCapabilitiesUpdateSchema, readCapability: 'drive.read'
  }),
  workspaceContract({
    provider: 'microsoft', router: 'MicrosoftIntegrationsController', account: microsoftAccount,
    services: microsoftServiceSchema, start: microsoftOAuthStartSchema.extend({
      capabilities: microsoftOAuthStartSchema.shape.capabilities.meta({ override: { minItems: 1 } }),
    }), update: microsoftCapabilitiesUpdateSchema, readCapability: 'onedrive.read'
  }),
] as const;
