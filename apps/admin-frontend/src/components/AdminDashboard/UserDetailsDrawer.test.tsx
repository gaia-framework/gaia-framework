import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ApiKey, User } from '../../types';
import UserDetailsDrawer from './UserDetailsDrawer';
const user: User = { id: 'preview-one', name: 'Preview One', email: 'one@example.test', role: 'user', status: 'active', providers: ['email', 'google'], type: 'user', createdAt: '2026-10-14' };
const key: ApiKey = { id: 'preview-key', name: 'Own credential', userId: user.id, createdAt: new Date('2026-10-14'), authorizationMode: 'scoped', capabilities: ['bot:receive-deliveries'] };
const base = { user, apiKeys: [Object.assign({}, key, { secret: 'must-not-leak', hash: 'private-hash' }), { ...key, id: 'other-key', userId: 'other-user', name: 'Other private credential' }], keysLoading: false, keysAvailable: true, keysError: null, onRetryKeys: vi.fn(), onClose: vi.fn(), onOpenCredentials: vi.fn() };
describe('User details privacy and recovery', () => {
  it('shows only selected-user metadata and excludes secrets, other users and mutation controls', () => {
    render(<UserDetailsDrawer {...base} />);
    const drawer = screen.getByRole('dialog', { name: 'Preview One' });
    expect(within(drawer).getByText('Own credential')).toBeInTheDocument();
    expect(within(drawer).getByText('Email, Google')).toBeInTheDocument();
    for (const value of ['Other private credential', 'other-key', 'must-not-leak', 'private-hash']) expect(drawer).not.toHaveTextContent(value);
    expect(within(drawer).queryByRole('button', { name: /Delete|Revoke/ })).not.toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close user details' }));
    expect(base.onClose).toHaveBeenCalledOnce();
  });
  it('distinguishes failed credential loading from an empty result and offers retry', () => {
    render(<UserDetailsDrawer {...base} apiKeys={[]} keysAvailable={false} keysError="Private server details" />);
    expect(screen.getByRole('alert')).toHaveTextContent('could not be refreshed');
    expect(screen.queryByText('No API keys')).not.toBeInTheDocument();
    expect(screen.queryByText('Private server details')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(base.onRetryKeys).toHaveBeenCalledOnce();
  });
  it('does not carry the previous user credentials into a newly selected account', () => {
    const { rerender } = render(<UserDetailsDrawer {...base} />);
    rerender(<UserDetailsDrawer {...base} user={{ ...user, id: 'empty-user', name: 'Preview Empty' }} />);
    expect(screen.getByRole('dialog', { name: 'Preview Empty' })).not.toHaveTextContent('Own credential');
    expect(screen.getByText('No API keys')).toBeInTheDocument();
  });
});
