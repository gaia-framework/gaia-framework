import type { HttpOperationExamples } from '../../../../../../shared/http/openapi/contractExamples.js';

const at = '2026-10-23T12:00:00.000Z';
const user = {
  id: 'user-example',
  type: 'user',
  email: 'alex@example.com',
  name: 'Alex Example',
  status: 'active',
  role: 'user',
  createdAt: at,
  updatedAt: at,
};
const key = {
  id: '00000000-0000-4000-8000-000000000001',
  userId: user.id,
  name: 'Automation',
  createdAt: at,
  authorizationMode: 'full',
  capabilities: [],
};
const service = {
  id: 'service-example',
  name: 'Example Discord Bot',
  type: 'service',
  servicePurpose: 'bot',
  status: 'active',
};
const botCredential = {
  service,
  apiKey: {
    id: '00000000-0000-4000-8000-000000000002',
    name: 'Example Discord Bot',
    authorizationMode: 'scoped',
    capabilities: ['bot:exchange-external-user'],
    secret: 'synthetic-bot-api-key-returned-once',
  },
};

export const adminExamples: Record<string, HttpOperationExamples> = {
  adminGetCredentialVerification: {
    response: { requiredLevel: 'phishing_resistant', satisfied: false, maxAgeMinutes: 15 },
  },
  adminListApiKeys: { response: [key] },
  adminCreateApiKey: {
    request: { userId: user.id, name: 'Automation' },
    response: { apiKey: 'synthetic-admin-api-key-returned-once' },
  },
  adminListBotServices: {
    response: [
      {
        service: { ...service, createdAt: at, updatedAt: at },
        credentials: [
          { ...key, userId: service.id, authorizationMode: 'scoped', capabilities: ['bot:exchange-external-user'] },
        ],
      },
    ],
  },
  adminCreateBotService: { request: { name: service.name }, response: botCredential },
  adminRotateBotServiceKey: { request: { keyId: key.id }, response: botCredential },
  adminGetOperationsStatus: {
    response: {
      version: '5.5.23',
      commit: '0000000000000000000000000000000000000000',
      deploymentMode: 'standalone',
      processRole: 'api',
      migrationMode: 'explicit',
      ready: true,
      dependencies: { database: 'ready' },
      observedAt: at,
    },
  },
  adminListUsers: { response: [{ ...user, providers: ['email'] }] },
  adminCreateUser: {
    request: { email: 'alex@example.com', name: 'Alex Example', provider: 'email', role: 'user', type: 'user' },
    response: 'User created successfully',
  },
  adminGetUser: { response: user },
  adminUpdateUserRole: { request: { role: 'admin' }, response: 'User role updated successfully' },
  adminDeleteUser: { response: 'User deleted successfully' },
  adminLookupExternalUser: {
    request: { provider: 'discord', providerUserId: '123456789012345678' },
    response: { linked: true, user: { id: user.id } },
  },
  adminResolveExternalUser: {
    request: { provider: 'discord', providerUserId: '123456789012345678', username: 'alex-example' },
    response: user,
  },
  adminListAccessRecoveryRequests: {
    response: [
      {
        requestId: 'recovery-example',
        userId: user.id,
        email: 'alex@example.com',
        recoveryType: 'lost_all_factors',
        status: 'pending_admin_approval',
        requiresAdminApproval: true,
        availableAt: at,
        expiresAt: '2026-10-30T12:00:00.000Z',
        createdAt: at,
        emailVerifiedAt: at,
      },
    ],
  },
  adminApproveAccessRecovery: { response: { message: 'Account recovery request approved' } },
  adminRejectAccessRecovery: {
    request: { reason: 'Account ownership could not be confirmed.' },
    response: { message: 'Account recovery request rejected' },
  },
  adminListAllowedUsers: {
    response: [{ id: 'allowlist-example', email: 'alex@example.com', addedBy: 'admin-example', addedAt: at }],
  },
  adminAddAllowedUser: { request: { email: 'alex@example.com' }, response: 'Allowed user added' },
  adminRemoveAllowedUser: { response: 'Allowed user removed' },
};
