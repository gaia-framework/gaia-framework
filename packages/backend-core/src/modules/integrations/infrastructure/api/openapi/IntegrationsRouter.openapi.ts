import { withOperationExamples } from '../../../../../shared/http/openapi/contractExamples.js';
import { integrationsExamples } from './IntegrationsExamples.openapi.js';
import { deskPermissions } from './WorkspaceIntegrationResponses.js';
import { z } from 'zod';
import type { ZodOpenApiOperationObject } from 'zod-openapi';
import type { HttpApiContract } from '../../../../../shared/http/openapi/HttpApiContract.js';
import {
  DatabaseBooleanSchema,
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../shared/http/openapi/contractHelpers.js';

import { customMcpInput, customServerFields } from '../../../../../shared/interfaces/CustomMcpServer.js';
import { appleMcpReceipt, personalMcpId, personalMcpCallback } from '../requests/PersonalMcpRequests.js';

const personalServerId = pathParameter('serverId', personalMcpId);
const personalReadSecurity = readSecurity.filter(scheme => !('apiKeyAuth' in scheme));
const personalWriteSecurity = writeSecurity.filter(scheme => !('apiKeyAuth' in scheme));
const connectionStatus = z.object({ connected: z.boolean() });

function personalResponse(schema: z.ZodType, description: string) {
  return {
    ...jsonResponse(schema, description),
    headers: { 'Cache-Control': { schema: { type: 'string' as const, enum: ['no-store'] } } },
  };
}

const error = z.object({
  error: z.string(),
  code: z.string().optional(),
  message: z.string().optional(),
  status: z.number().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

function integrationErrors(...statuses: number[]) {
  return Object.fromEntries(statuses.map(status => [
    String(status),
    jsonResponse(error, `HTTP ${status} integration request error`),
  ]));
}
const flow = z.object({ challenge: z.string().min(1), redirectUri: z.string().min(1) });
const transaction = z.object({ txnId: z.string() });
const oauthUrl = z.object({ oauthUrl: z.string() });
const installUrl = z.object({ installUrl: z.string() });
const transactionParameter = queryParameter(
  'txnId',
  z.string(),
  'Transaction created by the corresponding start operation.',
  true,
);
const provider = pathParameter('provider', z.enum(['x', 'github', 'spotify']));
const redirectParameter = queryParameter('redirectUri', z.string(), 'Allowlisted client return URI.', true);
const redirect = {
  description: 'Redirect to the provider or validated client return URI',
  headers: { Location: { schema: { type: 'string' as const } } },
};
const callbackResponses = {
  200: {
    description: 'Completion page or native app handoff',
    content: {
      'text/html': {
        schema: z.string(),
        example: '<html><body><h2>Integration connected!</h2><p>You may now close this window.</p></body></html>',
      },
    },
  },
  302: redirect,
  ...integrationErrors(400, 403, 500),
};

function callback(operationId: string, summary: string): ZodOpenApiOperationObject {
  return {
    operationId,
    summary,
    tags: ['Integrations'],
    security: [],
    parameters: [
      queryParameter('code', z.string(), undefined, true),
      queryParameter('state', z.string(), 'One-time provider state.', true),
    ],
    responses: callbackResponses,
  };
}

export const integrationsHttpContract: HttpApiContract = withOperationExamples(
  {
    router: 'IntegrationsRouter',
    tags: [
      {
        name: 'Integrations',
        description:
          'User-owned provider connections. Provider-specific routes are mounted only when that integration is enabled. OAuth callbacks are public and validate one-time provider state.',
      },
    ],
    paths: {
      '/mcp/endpoints': {
        get: { operationId: 'integrationsListMcpEndpoints', summary: 'List the deployment endpoint policy and your remote endpoints',
          tags: ['Integrations'], security: personalReadSecurity, responses: {
            200: personalResponse(z.object({ mode: z.enum(["approved-origins", "any-public-https"]), origins: z.array(z.string()), servers: z.array(customServerFields.extend({ id: z.string() })) }), 'Personal endpoints'),
            ...integrationErrors(401, 403, 502),
          } },
        post: { operationId: 'integrationsSaveMcpEndpoint', summary: 'Save your remote endpoint, credential and enabled tools',
          tags: ['Integrations'], security: personalWriteSecurity, requestBody: jsonBody(customMcpInput),
          responses: { 200: personalResponse(z.object({ id: z.string() }), 'Saved endpoint'), ...integrationErrors(400, 401, 403, 429, 502) } },
      },
      '/mcp/endpoints/{serverId}': {
        delete: { operationId: 'integrationsDeleteMcpEndpoint', summary: 'Remove your remote endpoint and its credential',
          tags: ['Integrations'], security: personalWriteSecurity, parameters: [personalServerId],
          responses: { 200: personalResponse(connectionStatus, 'Removed endpoint'), ...integrationErrors(400, 401, 403, 429, 502) } },
      },
      '/mcp/servers': {
        get: { operationId: 'integrationsListPersonalMcp', summary: 'List personal MCP servers and the caller’s connection status',
          tags: ['Integrations'], security: personalReadSecurity, responses: {
            200: personalResponse(z.object({ servers: z.array(z.object({ id: z.string(), connected: z.boolean() })) }), 'Configured personal servers'),
            ...integrationErrors(401, 403, 502),
          } },
      },
      '/mcp/servers/{serverId}/connect': {
        post: { operationId: 'integrationsStartPersonalMcp', summary: 'Start a user-owned OAuth authorization with a configured MCP server',
          description: 'Up to eight starts per signed-in user in ten minutes. Completing an authorization uses a separate quota. Native sessions use the callback configured for their GAIA client ID and receive 409 if it is unavailable.',
          tags: ['Integrations'], security: personalWriteSecurity, parameters: [personalServerId], responses: {
            200: personalResponse(z.object({ authorizationUrl: z.string().check(z.url()), state: z.string() }), 'Open this URL in the initiating browser'),
            ...integrationErrors(400, 401, 403, 404, 409, 429, 502),
          } },
      },
      '/mcp/native/ios/callback': {
        get: { operationId: 'integrationsReceiveAppleMcp', summary: 'Return the provider browser to the GAIA Apple app', tags: ['Integrations'], security: [],
          description: 'The provider must return the original state, its exact issuer, and exactly one of code or error.',
          parameters: [queryParameter('state', personalMcpCallback.shape.state, undefined, true), queryParameter('iss', z.string().check(z.url()), undefined, true),
            queryParameter('code', z.string()), queryParameter('error', z.string())],
          responses: { 302: { description: 'Return an opaque receipt to the fixed GAIA app scheme', headers: { Location: { schema: { type: 'string' } } } },
            400: { description: 'Invalid or expired provider response', content: { 'text/plain': { schema: { type: 'string' }, example: 'Invalid MCP authorization response.' } } },
            ...integrationErrors(429) } },
      },
      '/mcp/servers/{serverId}/apple-receipt': {
        post: { operationId: 'integrationsRedeemAppleMcp', summary: 'Redeem a one-time receipt in the initiating iOS session',
          tags: ['Integrations'], security: [{ bearerAuth: [] }], parameters: [personalServerId], requestBody: jsonBody(appleMcpReceipt),
          responses: { 200: personalResponse(z.object({ outcome: z.enum(['connected', 'denied']) }), 'Provider consent outcome'),
            ...integrationErrors(400, 401, 403, 404, 429, 502) } },
      },
      '/mcp/servers/{serverId}/complete': {
        post: { operationId: 'integrationsCompletePersonalMcp', summary: 'Complete the signed-in user’s MCP authorization',
          description: 'Up to eight completions per signed-in user in ten minutes.',
          tags: ['Integrations'], security: personalWriteSecurity, parameters: [personalServerId], requestBody: jsonBody(personalMcpCallback),
          responses: { 200: personalResponse(connectionStatus, 'Account connected'), ...integrationErrors(400, 401, 403, 404, 429, 502) } },
      },
      '/mcp/servers/{serverId}': {
        delete: { operationId: 'integrationsDisconnectPersonalMcp', summary: 'Remove the signed-in user’s MCP credentials from GAIA',
          tags: ['Integrations'], security: personalWriteSecurity, parameters: [personalServerId],
          responses: { 200: personalResponse(connectionStatus, 'Account disconnected'), ...integrationErrors(400, 401, 403, 404, 429, 502) } },
      },
      '/': {
        get: {
          operationId: 'integrationsListAvailable',
          summary: 'List enabled provider integrations',
          tags: ['Integrations'],
          security: readSecurity,
          responses: {
            200: jsonResponse(z.object({
              integrations: z.array(
                z.object({
                  provider: z.string(),
                  name: z.string(),
                  description: z.string(),
                  enabled: z.boolean(),
                  supportsAppInstallFlow: z.boolean().optional(),
                  supportsOAuthFlow: z.boolean().optional(),
                  supportsAppOAuthFlow: z.boolean().optional(),
                  supportsAppInstallationLink: z.boolean().optional(),
                  capabilities: z.array(z.object({ id: z.string(), name: z.string(), description: z.string() })).optional(),
                }),
              ),
            }), 'List enabled provider integrations'),
            ...integrationErrors(401, 403, 500),
          },
        },
      },
      '/connected': {
        get: {
          operationId: 'integrationsListConnected',
          summary: 'List your connected integration accounts',
          tags: ['Integrations'],
          security: readSecurity,
          responses: {
            200: jsonResponse(z.object({
              integrations: z.array(
                z.object({
                  provider: z.string(),
                  providerAccountId: z.string(),
                  providerAccountUsername: z.string().nullish(),
                  createdAt: z.iso.datetime().optional().describe('Legacy credential creation timestamp. Microsoft MSAL accounts do not have this field.'),
                  scopes: z.array(z.string()).optional(),
                  isPrimary: DatabaseBooleanSchema.optional(),
                  authType: z.string(),
                  metadata: z.record(z.string(), z.unknown()).optional(),
                  email: z.string().optional(),
                  displayName: z.string().optional(),
                  grantedCapabilities: z.array(z.string()).optional(),
                  enabledCapabilities: z.array(z.string()).optional(),
                  missingCapabilities: z.array(z.string()).optional(),
                  deskPermissions,
                  reconnectRequired: z.boolean().optional(),
                  revocationPending: z.boolean().optional(),
                  status: z.enum(['connected', 'reconnect_required']).optional(),
                  isDefaultFor: z.array(z.string()).optional(),
                  preferredCalendarId: z.string().optional(),
                  tenantId: z.string().optional(),
                  accountKind: z.enum(['personal', 'organization']).optional(),
                }),
              ),
            }), 'List your connected integration accounts'),
            ...integrationErrors(400, 401, 403, 500),
          },
        },
      },
      '/x/oauth/callback': { get: callback('integrationsCompleteXOAuth', 'Complete X OAuth connection') },
      '/github/oauth/callback': {
        get: {
          ...callback('integrationsCompleteGithubOAuth', 'Complete GitHub OAuth connection'),
          responses: { ...callbackResponses, ...integrationErrors(503) },
        },
      },
      '/spotify/oauth/callback': {
        get: callback('integrationsCompleteSpotifyOAuth', 'Complete Spotify OAuth connection'),
      },
      '/github/app/callback': {
        get: {
          ...callback('integrationsCompleteGithubAppOAuth', 'Complete GitHub App user authorization'),
          responses: { ...callbackResponses, ...integrationErrors(409, 503) },
        },
      },
      '/github/app/setup': {
        get: {
          operationId: 'integrationsCompleteGithubAppSetup',
          summary: 'Complete GitHub App installation setup',
          tags: ['Integrations'],
          security: [],
          parameters: [
            queryParameter('state', z.string(), undefined, true),
            queryParameter('installation_id', z.string(), undefined, true),
          ],
          responses: { ...callbackResponses, ...integrationErrors(409, 503) },
        },
      },
      '/github/app/oauth/authorize': {
        get: {
          operationId: 'integrationsAuthorizeGithubAppOAuth',
          summary: 'Start GitHub App user authorization',
          tags: ['Integrations'],
          security: readSecurity,
          parameters: [redirectParameter],
          responses: { 302: redirect, ...integrationErrors(400, 401, 403, 500, 503) },
        },
      },
      '/github/app/oauth/start': {
        post: {
          operationId: 'integrationsStartGithubAppOAuth',
          summary: 'Create a GitHub App OAuth transaction',
          tags: ['Integrations'],
          security: writeSecurity,
          requestBody: jsonBody(flow),
          responses: {
            200: jsonResponse(transaction, 'Create a GitHub App OAuth transaction'),
            ...integrationErrors(400, 401, 403, 500, 503),
          },
        },
      },
      '/github/app/oauth/url': {
        get: {
          operationId: 'integrationsGetGithubAppOAuthUrl',
          summary: 'Get a GitHub App authorization URL',
          tags: ['Integrations'],
          security: readSecurity,
          responses: {
            200: jsonResponse(oauthUrl, 'Get a GitHub App authorization URL'),
            ...integrationErrors(400, 401, 403, 404, 500, 503),
          },
          parameters: [transactionParameter],
        },
      },
      '/github/app/installations/{installationId}/repositories': {
        get: {
          operationId: 'integrationsListGithubAppRepositories',
          summary: 'List repositories readable by the signed-in GitHub user for an installation',
          tags: ['Integrations'],
          security: readSecurity,
          parameters: [pathParameter('installationId', z.string().regex(/^[1-9]\d{0,19}$/))],
          responses: {
            200: personalResponse(z.object({
              repositories: z.array(z.object({ id: z.string(), fullName: z.string() })),
            }), 'Repositories readable by the signed-in GitHub user'),
            ...integrationErrors(400, 401, 403, 503),
          },
        },
      },
      '/github/app/installations': {
        get: {
          operationId: 'integrationsListGithubAppInstallations',
          summary: 'List installations available to your GitHub App authorization',
          tags: ['Integrations'],
          security: readSecurity,
          parameters: [queryParameter('scope', z.literal('linked'), 'List active installations linked to the signed-in owner for workflow execution. Omit for installation linking in Settings.')],
          responses: {
            200: personalResponse(z.object({
              installations: z.array(
                z.object({
                  id: z.union([z.number(), z.string()]),
                  accountLogin: z.string().optional(),
                  accountType: z.string().optional(),
                  accountId: z.union([z.number(), z.string()]).optional(),
                  permissions: z.record(z.string(), z.string()).optional(),
                  appId: z.number().optional(),
                  targetType: z.string().optional(),
                }),
              ),
            }), 'List installations available to your GitHub App authorization'),
            ...integrationErrors(400, 401, 403, 404, 409, 500, 503),
          },
        },
      },
      '/github/app/link-installation': {
        post: {
          operationId: 'integrationsLinkGithubAppInstallation',
          summary: 'Link an accessible GitHub App installation',
          tags: ['Integrations'],
          security: writeSecurity,
          requestBody: jsonBody(z.object({
            installationId: z.string().min(1),
            accountLogin: z.string().min(1),
            accountType: z.string().optional(),
          })),
          responses: {
            200: jsonResponse(z.object({ success: z.boolean() }), 'Link an accessible GitHub App installation'),
            ...integrationErrors(400, 401, 403, 409, 500, 503),
          },
        },
      },
      '/github/app/install': {
        get: {
          operationId: 'integrationsInstallGithubApp',
          summary: 'Start GitHub App installation',
          tags: ['Integrations'],
          security: readSecurity,
          parameters: [redirectParameter],
          responses: { 302: redirect, ...integrationErrors(400, 401, 403, 500, 503) },
        },
      },
      '/github/app/start': {
        post: {
          operationId: 'integrationsStartGithubAppInstallation',
          summary: 'Create a GitHub App installation transaction',
          tags: ['Integrations'],
          security: writeSecurity,
          requestBody: jsonBody(flow),
          responses: {
            200: jsonResponse(transaction, 'Create a GitHub App installation transaction'),
            ...integrationErrors(400, 401, 403, 500, 503),
          },
        },
      },
      '/github/app/url': {
        get: {
          operationId: 'integrationsGetGithubAppInstallationUrl',
          summary: 'Get a GitHub App installation URL',
          tags: ['Integrations'],
          security: readSecurity,
          responses: {
            200: jsonResponse(installUrl, 'Get a GitHub App installation URL'),
            ...integrationErrors(400, 401, 403, 404, 500, 503),
          },
          parameters: [transactionParameter],
        },
      },
      '/{provider}/oauth/authorize': {
        get: {
          operationId: 'integrationsAuthorizeProviderOAuth',
          summary: 'Start provider OAuth authorization',
          tags: ['Integrations'],
          security: readSecurity,
          parameters: [provider, redirectParameter],
          responses: { 302: redirect, ...integrationErrors(400, 401, 403, 500, 503) },
        },
      },
      '/oauth/start': {
        post: {
          operationId: 'integrationsStartOAuthTransaction',
          summary: 'Create a provider OAuth transaction',
          tags: ['Integrations'],
          security: writeSecurity,
          requestBody: jsonBody(flow),
          responses: {
            200: jsonResponse(transaction, 'Create a provider OAuth transaction'),
            ...integrationErrors(400, 401, 403, 500),
          },
        },
      },
      '/{provider}/oauth/url': {
        get: {
          operationId: 'integrationsGetProviderOAuthUrl',
          summary: 'Get a provider authorization URL',
          tags: ['Integrations'],
          security: readSecurity,
          responses: {
            200: jsonResponse(oauthUrl, 'Get a provider authorization URL'),
            ...integrationErrors(400, 401, 403, 404, 500, 503),
          },
          parameters: [provider, transactionParameter],
        },
      },
      '/{provider}': {
        delete: {
          operationId: 'integrationsDelete',
          summary: 'Disconnect an integration account',
          tags: ['Integrations'],
          security: writeSecurity,
          responses: {
            200: jsonResponse(z.object({ success: z.boolean() }), 'Disconnect an integration account'),
            ...integrationErrors(400, 401, 403, 404, 500),
          },
          parameters: [
            provider,
            queryParameter('providerAccountUsername', z.string()),
            queryParameter('authType', z.enum(['oauth', 'app_oauth', 'app_installation'])),
          ],
        },
      },
      '/{provider}/{accountId}/primary': {
        patch: {
          operationId: 'integrationsSetPrimary',
          summary: 'Choose a primary integration account',
          tags: ['Integrations'],
          security: writeSecurity,
          responses: {
            200: jsonResponse(z.object({ message: z.string() }), 'Choose a primary integration account'),
            ...integrationErrors(400, 401, 403, 404, 500),
          },
          parameters: [provider, pathParameter('accountId')],
        },
      },
    },
  },
  integrationsExamples,
);
