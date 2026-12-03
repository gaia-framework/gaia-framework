import type { HttpOperationExamples } from '../../../../../../../shared/http/openapi/contractExamples.js';

const at = '2026-10-23T12:00:00.000Z';
const expiresAt = '2026-10-24T12:00:00.000Z';
const token = { token: 'synthetic-email-token' };
const proof = { passkeyVerificationToken: 'synthetic-passkey-verification-token' };
const currentUser = {
  id: 'user-example',
  email: 'alex@example.com',
  name: 'Alex Example',
  role: 'user',
  type: 'user',
  status: 'active',
  identities: [
    {
      id: 'identity-example',
      userId: 'user-example',
      provider: 'email',
      providerUserId: 'alex@example.com',
      email: 'alex@example.com',
      verifiedAt: at,
      createdAt: at,
      updatedAt: at,
    },
  ],
  authenticators: [
    { id: 'authenticator-example', type: 'webauthn', backedUp: 1, createdAt: at, updatedAt: at },
  ],
};
const pendingEmail = {
  availability: 'available',
  status: 'pending',
  eligibleEmails: [{ email: 'alex@example.com', providers: ['email'] }],
  email: 'alex.new@example.com',
  expiresAt,
  resendAvailableAt: '2026-10-23T12:01:00.000Z',
  resendCount: 0,
};
const summary = { summary: { conversations: 4, integrations: 1, apiKeys: 2, workspaces: 0 } };

export const usersExamples: Record<string, HttpOperationExamples> = {
  usersRegister: {
    request: { email: 'alex@example.com', password: 'synthetic-example-password', name: 'Alex Example' },
    response: { userId: 'user-example', email: 'alex@example.com', name: 'Alex Example', createdAt: at, updatedAt: at },
  },
  usersConfirmEmail: { response: { message: 'Email confirmed successfully' } },
  usersRecoverDeletedAccount: { request: token, response: { message: 'Account recovered successfully' } },
  usersResendRecoveryEmail: {
    request: { email: 'alex@example.com' },
    response: { message: 'If the account can be recovered, a recovery email has been sent.' },
  },
  usersRequestAccessRecovery: {
    request: { email: 'alex@example.com', recoveryType: 'lost_passkey' },
    response: { message: 'If eligible, an account recovery email has been sent.' },
  },
  usersGetAccessRecoveryStatus: {
    request: token,
    response: {
      requestId: 'recovery-example',
      userId: 'user-example',
      email: 'alex@example.com',
      recoveryType: 'lost_passkey',
      status: 'pending_delay',
      requiresAdminApproval: false,
      availableAt: expiresAt,
      expiresAt: '2026-10-30T12:00:00.000Z',
      createdAt: at,
      emailVerifiedAt: at,
    },
  },
  usersCompleteAccessRecovery: {
    request: { ...token, newPassword: 'synthetic-replacement-password' },
    response: { message: 'Account access recovered successfully' },
  },
  usersCancelAccessRecovery: { request: token, response: { message: 'Account recovery canceled' } },
  usersConfirmAccountEmailChange: { request: token, response: { status: 'confirmed' } },
  usersGetCurrent: { response: currentUser },
  usersGetCustomInstructions: {
    response: { instructions: 'Prefer concise answers with links to sources.', updatedAt: at },
  },
  usersReplaceCustomInstructions: {
    request: { instructions: 'Prefer concise answers with links to sources.' },
    response: { instructions: 'Prefer concise answers with links to sources.', updatedAt: at },
  },
  usersGetAccountEmailChange: {
    response: {
      availability: 'available',
      status: 'none',
      eligibleEmails: [{ email: 'alex@example.com', providers: ['email'] }],
    },
  },
  usersRequestAccountEmailChange: { request: { newEmail: 'alex.new@example.com', ...proof }, response: pendingEmail },
  usersResendAccountEmailChange: { response: { ...pendingEmail, resendCount: 1 } },
  usersUpdateProfile: { request: { name: 'Alex Example' }, response: currentUser },
  usersChangePassword: {
    request: { currentPassword: 'synthetic-current-password', newPassword: 'synthetic-new-password' },
    response: { message: 'Password changed successfully' },
  },
  usersRenameAuthenticator: {
    request: { nickname: 'Example laptop' },
    response: { ...currentUser, authenticators: [{ ...currentUser.authenticators[0], nickname: 'Example laptop' }] },
  },
  usersAddEmailSignInMethod: {
    request: { email: 'alex@example.com', password: 'synthetic-example-password' },
    response: { message: 'Email sign-in method added successfully' },
  },
  usersUnlinkIdentity: {},
  usersListApiKeys: {
    response: [
      {
        id: 'key-example',
        userId: 'user-example',
        name: 'Local development',
        createdAt: at,
        authorizationMode: 'full',
        capabilities: [],
      },
    ],
  },
  usersCreateApiKey: {
    request: { name: 'Local development' },
    response: { apiKey: 'synthetic-api-key-returned-once' },
  },
  usersRequestAccountDeletion: {
    request: { confirmationText: 'DELETE MY ACCOUNT', ...proof },
    response: { message: 'Account deletion scheduled', scheduledFor: '2026-11-22T12:00:00.000Z' },
  },
  usersGetDuplicateSummary: { response: summary },
  usersResolveDuplicate: { request: { confirmationText: 'DELETE DUPLICATE ACCOUNT', ...proof }, response: summary },
};
