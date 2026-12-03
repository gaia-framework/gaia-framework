import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CurrentUser } from '../../services/UserService';
import AccountSection from './AccountSection';

const { auth, copyText } = vi.hoisted(() => ({ auth: { currentUser: null as CurrentUser | null }, copyText: vi.fn() }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('../../utils/clipboard', () => ({ copyTextToClipboard: copyText }));

describe('My account', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.currentUser = { id: 'current-admin-id', name: 'Preview Administrator', email: 'admin@example.test', role: 'admin', status: 'active', type: 'user', identities: [], authenticators: [] };
  });

  it('shows the signed-in account, copies its ID and opens the existing security settings', () => {
    const onOpenSecurity = vi.fn();
    render(<AccountSection onOpenSecurity={onOpenSecurity} />);
    expect(screen.getByRole('region', { name: 'Current signed-in GAIA account' })).toHaveTextContent('Preview Administrator');
    expect(screen.getByText('current-admin-id')).toBeInTheDocument();
    expect(screen.getAllByText('Administrator')).toHaveLength(2);
    expect(screen.getByText('active')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy your user ID' }));
    expect(copyText).toHaveBeenCalledWith('current-admin-id', 'User ID copied!');
    fireEvent.click(screen.getByRole('button', { name: 'Manage security' }));
    expect(onOpenSecurity).toHaveBeenCalledOnce();
  });

  it('handles missing profile fields without guessing the current identity', () => {
    auth.currentUser = { ...auth.currentUser!, name: ' ', email: undefined };
    render(<AccountSection onOpenSecurity={vi.fn()} />);
    expect(screen.getAllByText('Name not set')).toHaveLength(2);
    expect(screen.getAllByText('Email unavailable')).toHaveLength(2);
    expect(screen.getByText('current-admin-id')).toBeInTheDocument();
  });

  it('reports unavailable account details when the auth context has no user', () => {
    auth.currentUser = null;
    render(<AccountSection onOpenSecurity={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Your account details are unavailable');
    expect(screen.queryByRole('button', { name: 'Copy your user ID' })).not.toBeInTheDocument();
  });
});
