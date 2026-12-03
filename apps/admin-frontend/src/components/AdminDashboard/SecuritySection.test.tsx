import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CurrentUser } from '../../services/UserService';
import SecuritySection from './SecuritySection';

const mocks = vi.hoisted(() => ({
  getMe: vi.fn(), getAccountEmailChangeStatus: vi.fn(), createIdentityLinkToken: vi.fn(),
  unlinkIdentity: vi.fn(), setCurrentUser: vi.fn(),
}));

vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ currentUser: account, setCurrentUser: mocks.setCurrentUser }) }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({
  authService: { createIdentityLinkToken: mocks.createIdentityLinkToken },
  userService: { getMe: mocks.getMe, getAccountEmailChangeStatus: mocks.getAccountEmailChangeStatus, unlinkIdentity: mocks.unlinkIdentity },
}) }));
vi.mock('../../lib/auth/msalClient', () => ({
  ensureMsalInitialized: vi.fn(), msalClient: {}, presentMicrosoftAuthenticationError: () => null, resolveMicrosoftAuthority: vi.fn(),
}));
vi.mock('@gaia-framework/auth-ui', () => ({ AccountEmailChangeCard: () => null, SignedInAccountSummary: () => null }));
vi.mock('./AdminCredentialSecurityPanel', () => ({ default: () => null }));
vi.mock('./AuthorizationSessionsPanel', () => ({ default: () => null }));
vi.mock('./AdminGoogleIdentityCard', () => ({ default: () => null }));

const account: CurrentUser = {
  id: 'administrator', role: 'owner', type: 'user', status: 'active', authenticators: [],
  identities: ['msentra', 'apple'].map(provider => ({
    id: `${provider}-identity`, provider, providerUserId: `${provider}-subject`, email: `${provider}@example.test`,
    createdAt: '2026-10-14T12:00:00Z', updatedAt: '2026-10-14T12:00:00Z',
  })),
};

describe('Identity unlink confirmation errors', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getMe.mockResolvedValue(account);
    mocks.getAccountEmailChangeStatus.mockResolvedValue({ availability: 'available', status: 'none', eligibleEmails: [] });
    mocks.createIdentityLinkToken.mockRejectedValue(new Error('Preview link unavailable'));
  });

  it.each(['Microsoft', 'Apple'])('clears a stale %s link error before opening unlink', async provider => {
    render(<SecuritySection onLogout={vi.fn()} />);
    await waitFor(() => expect(mocks.setCurrentUser).toHaveBeenCalledWith(account));
    const providerCard = screen.getByRole('heading', { name: provider }).closest('article')!;
    fireEvent.click(within(providerCard).getByRole('button', { name: 'Add Another' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Preview link unavailable');

    fireEvent.click(within(providerCard).getByRole('button', { name: 'Unlink' }));
    const dialog = screen.getByRole('dialog', { name: 'Unlink sign-in method' });
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Preview link unavailable')).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(mocks.unlinkIdentity).not.toHaveBeenCalled();
  });
});
