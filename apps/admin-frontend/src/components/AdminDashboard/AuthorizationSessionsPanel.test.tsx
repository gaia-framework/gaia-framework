import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AuthorizationSessionsPanel from './AuthorizationSessionsPanel';

const { service } = vi.hoisted(() => ({ service: {
  listSessions: vi.fn(), revokeSession: vi.fn(), revokeOtherSessions: vi.fn(), revokeAllSessions: vi.fn(),
} }));
vi.mock('../../hooks/useServices', () => ({ useServices: () => ({ authService: service }) }));

const currentSession = { id: 'current-1', clientLabel: 'GAIA Admin', current: true, lastUsedAt: '2026-10-14T12:00:00Z', expiresAt: '2026-10-20T12:00:00Z' };
const otherSession = { ...currentSession, id: 'device-2', clientLabel: 'Other device', current: false };

describe('Administrator session controls', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    service.listSessions.mockResolvedValue({ sessions: [currentSession, otherSession] });
    service.revokeSession.mockResolvedValue(undefined);
    service.revokeOtherSessions.mockResolvedValue(undefined);
    service.revokeAllSessions.mockResolvedValue(undefined);
  });

  it('requires confirmation, supports cancellation, and revokes only the selected session', async () => {
    render(<AuthorizationSessionsPanel onLogout={vi.fn()} />);
    await screen.findByText('Other device');
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(service.revokeSession).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Revoke session' });
    expect(within(dialog).getByText('Other device')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(service.revokeSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke session' }));
    await waitFor(() => expect(service.revokeSession).toHaveBeenCalledExactlyOnceWith('device-2'));
    expect(service.revokeAllSessions).not.toHaveBeenCalled();
  });

  it('confirms global sign-out before revoking sessions or logging out locally', async () => {
    const onLogout = vi.fn();
    render(<AuthorizationSessionsPanel onLogout={onLogout} />);
    await screen.findByText('Other device');
    fireEvent.click(screen.getByRole('button', { name: 'Sign Out Everywhere' }));
    expect(service.revokeAllSessions).not.toHaveBeenCalled();
    expect(onLogout).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere' }));
    await waitFor(() => expect(service.revokeAllSessions).toHaveBeenCalledOnce());
    expect(onLogout).toHaveBeenCalledOnce();
  });

  it('explains an empty session list and disables signing out nonexistent other sessions', async () => {
    service.listSessions.mockResolvedValue({ sessions: [] });
    render(<AuthorizationSessionsPanel onLogout={vi.fn()} />);
    expect(await screen.findByText('No active sessions to show.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign Out Others' })).toBeDisabled();
  });

  it('keeps a failed revocation open for retry without falsely reporting success', async () => {
    service.revokeSession.mockRejectedValueOnce(new Error('Device could not be signed out'));
    render(<AuthorizationSessionsPanel onLogout={vi.fn()} />);
    await screen.findByText('Other device');
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke session' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Device could not be signed out');
    expect(screen.getByRole('dialog', { name: 'Revoke session' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke session' }));
    await waitFor(() => expect(service.revokeSession).toHaveBeenCalledTimes(2));
  });
});
