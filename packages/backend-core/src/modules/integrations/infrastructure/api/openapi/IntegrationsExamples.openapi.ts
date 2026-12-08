import type { HttpOperationExamples } from '../../../../../shared/http/openapi/contractExamples.js';

const flow = { challenge: 'synthetic-pkce-challenge', redirectUri: 'https://gaia.example/integrations/complete' };
const transaction = { txnId: 'transaction-example' };
const oauthUrl = {
  oauthUrl: 'https://github.com/login/oauth/authorize?client_id=synthetic-client&state=synthetic-state',
};
export const integrationsExamples: Record<string, HttpOperationExamples> = {
  integrationsListMcpEndpoints: { response: { mode: 'approved-origins', origins: ['https://mcp.example'], servers: [] } },
  integrationsSaveMcpEndpoint: { request: { label: 'Reference', url: 'https://mcp.example/mcp', tools: ['search'] }, response: { id: '0123456789abcdef0123456789abcdef' } },
  integrationsDeleteMcpEndpoint: { response: { connected: false } },
  integrationsListPersonalMcp: { response: { servers: [{ id: 'tasks', connected: false }] } },
  integrationsStartPersonalMcp: { response: { authorizationUrl: 'https://tasks.example/authorize?client_id=gaia', state: 'mcp-11111111-1111-4111-8111-111111111111' } },
  integrationsRedeemAppleMcp: {
    request: { state: 'mcp-11111111-1111-4111-8111-111111111111', receipt: 'a'.repeat(43) },
    response: { outcome: 'connected' },
  },
  integrationsCompletePersonalMcp: { request: { state: 'mcp-11111111-1111-4111-8111-111111111111', code: 'synthetic-code', issuer: 'https://tasks.example' }, response: { connected: true } },
  integrationsDisconnectPersonalMcp: { response: { connected: false } },
  integrationsListAvailable: {
    response: {
      integrations: [
        {
          provider: 'github',
          name: 'GitHub',
          description: 'Connect repositories and pull requests.',
          enabled: true,
          supportsAppInstallFlow: true,
          supportsOAuthFlow: false,
          supportsAppOAuthFlow: true,
          supportsAppInstallationLink: true,
        },
      ],
    },
  },
  integrationsListConnected: {
    response: {
      integrations: [
        {
          provider: 'github',
          providerAccountId: '123456',
          providerAccountUsername: 'alex-example',
          createdAt: '2026-10-23T12:00:00.000Z',
          scopes: ['read:user', 'repo'],
          isPrimary: true,
          authType: 'oauth',
        },
      ],
    },
  },
  integrationsStartGithubAppOAuth: { request: flow, response: transaction },
  integrationsGetGithubAppOAuthUrl: { response: oauthUrl },
  integrationsListGithubAppRepositories: {
    response: { repositories: [{ id: '421', fullName: 'example-org/app' }] },
  },
  integrationsListGithubAppInstallations: {
    responses: {
      409: { error: 'GitHub App OAuth token refresh is already in progress.', code: 'refresh_in_progress' },
    },
    response: {
      installations: [
        {
          id: 123456,
          accountLogin: 'example-org',
          accountType: 'Organization',
          accountId: 234567,
          permissions: { contents: 'read', pull_requests: 'write' },
          appId: 345678,
          targetType: 'Organization',
        },
      ],
    },
  },
  integrationsLinkGithubAppInstallation: {
    responses: {
      409: { error: 'This GitHub App installation is already linked through another GitHub authorization.', code: 'github_authorization_conflict' },
    },
    request: { installationId: '123456', accountLogin: 'example-org', accountType: 'Organization' },
    response: { success: true },
  },
  integrationsStartGithubAppInstallation: { request: flow, response: transaction },
  integrationsGetGithubAppInstallationUrl: {
    response: { installUrl: 'https://github.com/apps/example-gaia/installations/new?state=synthetic-state' },
  },
  integrationsStartOAuthTransaction: { request: flow, response: transaction },
  integrationsGetProviderOAuthUrl: { response: oauthUrl },
  integrationsDelete: { response: { success: true } },
  integrationsSetPrimary: { response: { message: 'Primary integration updated' } },
};
