import { fireEvent, render, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../services/AuthService';
import ApiKeysSection from './ApiKeysSection';

const {
  getCredentialVerificationMock,
  completePasskeyStepUpFlowMock,
  createBotServiceMock,
  createApiKeyMock,
  rotateApiKeyMock,
  revokeApiKeyMock,
  deleteUserMock,
  getMeMock,
  logoutMock,
  clearAuthStateMock,
  toastErrorMock,
  toastSuccessMock,
} = vi.hoisted(() => ({
  getCredentialVerificationMock: vi.fn(),
  completePasskeyStepUpFlowMock: vi.fn(),
  createBotServiceMock: vi.fn(),
  createApiKeyMock: vi.fn(),
  rotateApiKeyMock: vi.fn(),
  revokeApiKeyMock: vi.fn(),
  deleteUserMock: vi.fn(),
  getMeMock: vi.fn(),
  logoutMock: vi.fn(),
  clearAuthStateMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastSuccessMock: vi.fn(),
}));

vi.mock('@mui/x-data-grid', () => ({
  DataGrid: ({
    rows,
    columns,
  }: {
    rows: Array<Record<string, unknown>>;
    columns: Array<{
      field: string;
      renderCell?: (params: { row: Record<string, unknown> }) => ReactNode;
    }>;
  }) => (
    <div data-testid="data-grid">
      {rows.map((row) => (
        <div key={String(row.id)}>
          {columns.map((column) => (
            <span key={column.field}>{column.renderCell?.({ row })}</span>
          ))}
        </div>
      ))}
    </div>
  ),
}));

vi.mock('react-toastify', () => ({
  toast: { success: toastSuccessMock, error: toastErrorMock },
}));

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ accessToken: 'admin-token', clearAuthState: clearAuthStateMock, currentUser: { authenticators: [] } }),
}));

vi.mock('../../services/AuthService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/AuthService')>()),
  completePasskeyStepUpFlow: completePasskeyStepUpFlowMock,
}));

vi.mock('../../config/config', async importOriginal => {
  const original = await importOriginal<typeof import('../../config/config')>();
  return { ...original, config: { ...original.config, gaiaAuthPasskeyEnabled: true } };
});

vi.mock('../../lib/auth/passkeys', () => ({
  isPasskeySupported: () => true,
  verifyWithPasskey: vi.fn(),
}));

vi.mock('../../hooks/useServices', () => {
  const services = {
    apiKeyService: {
      getCredentialVerification: getCredentialVerificationMock,
      createBotService: createBotServiceMock,
      createApiKey: createApiKeyMock,
      rotateBotServiceKey: rotateApiKeyMock,
      revokeApiKey: revokeApiKeyMock,
    },
    adminUserService: {
      deleteUser: deleteUserMock,
    },
    authService: { logout: logoutMock },
    userService: { getMe: getMeMock },
  };
  return { useServices: () => services };
});

describe('ApiKeysSection bot services', () => {
  beforeEach(() => {
    getCredentialVerificationMock.mockReset();
    getCredentialVerificationMock.mockResolvedValue({ requiredLevel: 'phishing_resistant', satisfied: true, maxAgeMinutes: 15 });
    createBotServiceMock.mockReset();
    createApiKeyMock.mockReset();
    rotateApiKeyMock.mockReset();
    revokeApiKeyMock.mockReset();
    deleteUserMock.mockReset();
    getMeMock.mockReset();
    getMeMock.mockResolvedValue({ authenticators: [{ id: 'passkey-1', type: 'webauthn' }] });
    logoutMock.mockReset();
    logoutMock.mockResolvedValue(undefined);
    clearAuthStateMock.mockReset();
    completePasskeyStepUpFlowMock.mockReset();
    toastErrorMock.mockReset();
    toastSuccessMock.mockReset();
  });

  it('preserves row actions, their targets, and the revoked state', async () => {
    rotateApiKeyMock.mockResolvedValue({ apiKey: { secret: 'rotated-test-secret' } });
    revokeApiKeyMock.mockResolvedValue(undefined);
    const onDataChanged = vi.fn();
    const key = { id: 'key-1', userId: 'bot-1', name: 'Test bot', createdAt: new Date('2026-09-01'), authorizationMode: 'scoped' as const, capabilities: [] };
    const props = { apiKeySearch: '', onSearchChange: vi.fn(), onDataChanged, onOpenSecurity: vi.fn(), users: [] };
    const view = render(<ApiKeysSection {...props} apiKeys={[key]} />);
    fireEvent.click(view.getByRole('button', { name: 'Rotate' }));
    expect(rotateApiKeyMock).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(view.queryByRole('dialog')).not.toBeInTheDocument());
    expect(rotateApiKeyMock).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: 'Rotate' }));
    fireEvent.click(view.getByRole('button', { name: 'Rotate key' }));
    await waitFor(() => expect(rotateApiKeyMock).toHaveBeenCalledWith('bot-1', 'key-1', undefined));
    expect(await view.findByText('rotated-test-secret')).toBeInTheDocument();
    fireEvent.click(view.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(view.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(view.getByRole('button', { name: 'Revoke' }));
    expect(revokeApiKeyMock).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: 'Revoke key' }));
    await waitFor(() => expect(revokeApiKeyMock).toHaveBeenCalledWith('key-1', undefined));
    await waitFor(() => expect(view.queryByRole('dialog')).not.toBeInTheDocument());
    view.rerender(<ApiKeysSection {...props} apiKeys={[{ ...key, revokedAt: new Date('2026-09-02') }]} />);
    expect(view.getByRole('button', { name: 'Revoke' })).toBeDisabled();
    expect(view.queryByRole('button', { name: 'Rotate' })).not.toBeInTheDocument();
    expect(view.getByRole('button', { name: 'Remove Service' })).toBeEnabled();
  });

  it('keeps credential search controlled and supports creating a general key without selecting a user', async () => {
    createApiKeyMock.mockResolvedValue({ apiKey: 'general-test-secret' });
    const onSearchChange = vi.fn();
    const view = render(<ApiKeysSection apiKeys={[]} users={[]} apiKeySearch="" onSearchChange={onSearchChange} onDataChanged={vi.fn()} onOpenSecurity={vi.fn()} />);
    fireEvent.change(view.getByRole('textbox', { name: 'Search API keys' }), { target: { value: 'query' } });
    expect(onSearchChange).toHaveBeenCalledWith('query');
    fireEvent.click(view.getByRole('button', { name: 'Create API Key' }));
    expect(view.getByRole('button', { name: 'Create' })).toBeDisabled();
    fireEvent.change(view.getByLabelText(/^API Key Name/), { target: { value: ' General credential ' } });
    fireEvent.click(view.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(createApiKeyMock).toHaveBeenCalledWith({ name: 'General credential' }, undefined));
    expect(await view.findByText('general-test-secret')).toBeInTheDocument();
  });

  it('opens passkey setup before submitting a bot name or provisioning a credential', async () => {
    getCredentialVerificationMock.mockResolvedValue({ requiredLevel: 'phishing_resistant', satisfied: false, maxAgeMinutes: 15 });
    const onOpenSecurity = vi.fn();
    const view = render(<ApiKeysSection apiKeys={[]} users={[]} apiKeySearch="" onSearchChange={vi.fn()} onDataChanged={vi.fn()} onOpenSecurity={onOpenSecurity} />);

    fireEvent.click(view.getByRole('button', { name: 'Create Bot Service' }));
    expect(await view.findByText(/A bot key keeps working after you sign out/)).toBeVisible();
    fireEvent.click(view.getByRole('button', { name: 'Set up a passkey' }));
    expect(onOpenSecurity).toHaveBeenCalledOnce();
    expect(createBotServiceMock).not.toHaveBeenCalled();
  });

  it.each([true, false])('describes the configured recent sign-in window when satisfied is %s', async satisfied => {
    getCredentialVerificationMock.mockResolvedValue({ requiredLevel: 'elevated', satisfied, maxAgeMinutes: 7 });
    const view = render(<ApiKeysSection apiKeys={[]} users={[]} apiKeySearch="" onSearchChange={vi.fn()} onDataChanged={vi.fn()} onOpenSecurity={vi.fn()} />);

    fireEvent.click(view.getByRole('button', { name: 'Create Bot Service' }));
    expect(await view.findByText(/past 7 minutes/)).toHaveTextContent(satisfied ? 'current sign-in meets' : 'ask you to verify again');
    expect(view.queryByRole('button', { name: 'Set up a passkey' })).not.toBeInTheDocument();
    expect(createBotServiceMock).not.toHaveBeenCalled();
  });

  it('can retry an unavailable preview and omits verification guidance when assurance is disabled', async () => {
    getCredentialVerificationMock.mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce({ requiredLevel: null, satisfied: true, maxAgeMinutes: 15 });
    const view = render(<ApiKeysSection apiKeys={[]} users={[]} apiKeySearch="" onSearchChange={vi.fn()} onDataChanged={vi.fn()} onOpenSecurity={vi.fn()} />);

    fireEvent.click(view.getByRole('button', { name: 'Create Bot Service' }));
    fireEvent.click(await view.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(view.queryByText(/Checking verification requirements/)).not.toBeInTheDocument());
    expect(view.queryByRole('alert')).not.toBeInTheDocument();
    expect(createBotServiceMock).not.toHaveBeenCalled();
  });

  it('creates a fixed bot service and presents its one-time secret', async () => {
    createBotServiceMock.mockResolvedValue({ apiKey: { secret: 'one-time-secret' } });
    const onDataChanged = vi.fn();
    const view = render(
      <ApiKeysSection
        apiKeys={[]}
        apiKeySearch=""
        onSearchChange={() => undefined}
        onDataChanged={onDataChanged}
        onOpenSecurity={() => undefined}
        users={[]}
      />,
    );

    fireEvent.click(view.getByRole('button', { name: 'Create Bot Service' }));
    fireEvent.change(view.getByLabelText(/^Service name/), { target: { value: 'Production bots' } });
    fireEvent.click(view.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(createBotServiceMock).toHaveBeenCalledWith('Production bots', undefined));
    expect(await view.findByText('one-time-secret')).toBeInTheDocument();
    expect(onDataChanged).toHaveBeenCalledOnce();
  });

  it('removes a bot service only after confirmation and refreshes identities and keys', async () => {
    deleteUserMock.mockResolvedValue(undefined);
    const onDataChanged = vi.fn();
    const view = render(
      <ApiKeysSection
        apiKeys={[{
          id: 'key-1',
          userId: 'bot-1',
          name: 'Production bots',
          createdAt: new Date('2026-08-11T00:00:00.000Z'),
          authorizationMode: 'scoped',
          capabilities: ['bot:exchange-external-user'],
        }]}
        apiKeySearch=""
        onSearchChange={() => undefined}
        onDataChanged={onDataChanged}
        onOpenSecurity={() => undefined}
        users={[{
          id: 'bot-1',
          provider: 'service',
          role: 'user',
          status: 'active',
          type: 'service',
          servicePurpose: 'bot',
          createdAt: '2026-08-11T00:00:00.000Z',
        }]}
      />,
    );

    fireEvent.click(view.getByRole('button', { name: 'Remove Service' }));
    fireEvent.click(view.getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(deleteUserMock).toHaveBeenCalledWith('bot-1', undefined));
    expect(onDataChanged).toHaveBeenCalledOnce();
  });

  it('verifies with a passkey and retries bot-service creation with the scoped token', async () => {
    createBotServiceMock
      .mockRejectedValueOnce(new ApiClientError('Verification required', {
        status: 403,
        code: 'assurance_required',
        details: {
          action: 'admin_credential_management',
          requiredLevel: 'phishing_resistant',
          currentLevel: 'elevated',
          reason: 'insufficient_level',
          maxAgeMinutes: 15,
        },
      }))
      .mockResolvedValueOnce({ apiKey: { secret: 'verified-secret' } });
    completePasskeyStepUpFlowMock.mockResolvedValue({ verificationToken: 'step-up-token' });

    const view = render(
      <ApiKeysSection
        apiKeys={[]}
        apiKeySearch=""
        onSearchChange={() => undefined}
        onDataChanged={() => undefined}
        onOpenSecurity={() => undefined}
        users={[]}
      />,
    );

    fireEvent.click(view.getByRole('button', { name: 'Create Bot Service' }));
    fireEvent.change(view.getByLabelText(/^Service name/), { target: { value: 'Production bots' } });
    fireEvent.click(view.getByRole('button', { name: 'Create' }));
    fireEvent.click(await view.findByRole('button', { name: 'Verify with Passkey' }));

    await waitFor(() => expect(completePasskeyStepUpFlowMock).toHaveBeenCalledWith(
      expect.anything(),
      'admin_credential_management',
      expect.objectContaining({ accessToken: 'admin-token' }),
    ));
    await waitFor(() => expect(createBotServiceMock).toHaveBeenLastCalledWith('Production bots', 'step-up-token'));
    expect(await view.findByText('verified-secret')).toBeInTheDocument();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('rejects a legacy credential challenge for bot-service deletion', async () => {
    deleteUserMock.mockRejectedValueOnce(new ApiClientError('Verification required', {
      status: 403,
      code: 'assurance_required',
      details: {
        action: 'admin_api_key_creation',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'elevated',
        reason: 'insufficient_level',
        maxAgeMinutes: 15,
      },
    }));

    const view = render(
      <ApiKeysSection
        apiKeys={[{
          id: 'key-1',
          userId: 'bot-1',
          name: 'Production bots',
          createdAt: new Date('2026-08-11T00:00:00.000Z'),
          authorizationMode: 'scoped',
          capabilities: ['bot:exchange-external-user'],
        }]}
        apiKeySearch=""
        onSearchChange={() => undefined}
        onDataChanged={() => undefined}
        onOpenSecurity={() => undefined}
        users={[]}
      />,
    );

    fireEvent.click(view.getByRole('button', { name: 'Remove Service' }));
    fireEvent.click(view.getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledWith(
      'The server returned an invalid verification challenge. Refresh and try again.',
    ));
    expect(completePasskeyStepUpFlowMock).not.toHaveBeenCalled();
  });

  it('directs administrators without an enrolled passkey to Security', async () => {
    createBotServiceMock.mockRejectedValueOnce(new ApiClientError('Verification required', {
      status: 403,
      code: 'assurance_required',
      details: {
        action: 'admin_credential_management',
        requiredLevel: 'phishing_resistant',
        currentLevel: 'elevated',
        reason: 'insufficient_level',
        maxAgeMinutes: 15,
      },
    }));
    getMeMock.mockResolvedValueOnce({ authenticators: [] });
    const onOpenSecurity = vi.fn();

    const view = render(
      <ApiKeysSection
        apiKeys={[]}
        apiKeySearch=""
        onSearchChange={() => undefined}
        onDataChanged={() => undefined}
        onOpenSecurity={onOpenSecurity}
        users={[]}
      />,
    );

    fireEvent.click(view.getByRole('button', { name: 'Create Bot Service' }));
    fireEvent.change(view.getByLabelText(/^Service name/), { target: { value: 'Production bots' } });
    fireEvent.click(view.getByRole('button', { name: 'Create' }));

    expect(await view.findByText(/No passkey is enrolled/)).toBeInTheDocument();
    fireEvent.click(view.getByRole('button', { name: 'Set Up Passkey' }));
    expect(onOpenSecurity).toHaveBeenCalledOnce();
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it('offers reauthentication for an expired elevated credential-management session', async () => {
    createBotServiceMock.mockRejectedValueOnce(new ApiClientError('Additional verification is required.', {
      status: 403,
      code: 'assurance_required',
      details: {
        action: 'admin_credential_management',
        requiredLevel: 'elevated',
        currentLevel: 'baseline',
        reason: 'auth_too_old',
        maxAgeMinutes: 15,
      },
    }));

    const view = render(
      <ApiKeysSection
        apiKeys={[]}
        apiKeySearch=""
        onSearchChange={() => undefined}
        onDataChanged={() => undefined}
        onOpenSecurity={() => undefined}
        users={[]}
      />,
    );

    fireEvent.click(view.getByRole('button', { name: 'Create Bot Service' }));
    fireEvent.change(view.getByLabelText(/^Service name/), { target: { value: 'Production bots' } });
    fireEvent.click(view.getByRole('button', { name: 'Create' }));

    expect(await view.findByText(/older than 15 minutes/)).toBeInTheDocument();
    expect(view.getByRole('button', { name: 'Sign In Again' })).toBeInTheDocument();
    expect(view.getByRole('button', { name: 'Verify with Passkey' })).toBeInTheDocument();
    expect(createBotServiceMock).toHaveBeenCalledTimes(1);
  });

});
