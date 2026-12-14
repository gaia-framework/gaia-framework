import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeContext } from '../../../../../contexts/ThemeContext';
import ProviderActions from './ProviderActions';
import ProviderBody from './ProviderBody';
import GithubInstallationsModal from '../modals/GithubInstallationsModal';

describe('configured GitHub authorization actions', () => {
  afterEach(cleanup);

  it('distinguishes the personal OAuth client from GitHub App discovery', () => {
    const authorize = vi.fn();
    const connect = vi.fn();
    render(<ProviderActions provider="github" showConnect showInstallApp showAppAuthorization
      connectLoading={false} installAppLoading={false} enableDiscoveryLoading={false}
      onConnect={connect} onInstallApp={vi.fn()} onEnableGithubDiscovery={authorize} />);
    fireEvent.click(screen.getByRole('button', { name: /Authorize GitHub App/ }));
    expect(authorize).toHaveBeenCalledOnce();
    expect(connect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Connect personal account/ }));
    expect(connect).toHaveBeenCalledWith('github');
    expect(authorize).toHaveBeenCalledOnce();
  });

  it('offers App authorization and installation without a legacy Connect action', () => {
    const authorize = vi.fn();
    const connect = vi.fn();
    render(<ProviderActions provider="github" showConnect={false} showInstallApp
      connectLoading={false} installAppLoading={false} enableDiscoveryLoading={false}
      onConnect={connect} onInstallApp={vi.fn()} onEnableGithubDiscovery={authorize} />);
    expect(screen.queryByRole('button', { name: 'Connect a new github account' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Authorize GitHub for user-scoped App access' }));
    expect(authorize).toHaveBeenCalledOnce();
    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Install github App' })).toBeInTheDocument();
  });

  it('keeps OAuth-only Connect and hides unavailable App actions', () => {
    render(<ProviderActions provider="github" showInstallApp={false}
      connectLoading={false} installAppLoading={false} enableDiscoveryLoading={false}
      onConnect={vi.fn()} onInstallApp={vi.fn()} onEnableGithubDiscovery={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Connect a new github account' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Authorize GitHub/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Install github App' })).toBeNull();
  });

  it('does not reintroduce legacy Connect through the empty-account panel', () => {
    render(<ProviderBody
      integration={{ provider: 'github', enabled: true, supportsOAuthFlow: false }}
      accounts={[]} discoveryAccounts={[]} discoveryLoading={false} actionLoading={null}
      onListInstallations={vi.fn()} onSetPrimary={vi.fn()} onRequestDisconnect={vi.fn()}
    />);

    expect(screen.getByText('No accounts connected.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('keeps App-user authorization reachable without a server installation signer', () => {
    const authorize = vi.fn();
    render(<ProviderActions provider="github" showConnect={false} showInstallApp={false} showAppAuthorization
      connectLoading={false} installAppLoading={false} enableDiscoveryLoading={false}
      onConnect={vi.fn()} onInstallApp={vi.fn()} onEnableGithubDiscovery={authorize} />);
    expect(screen.queryByRole('button', { name: 'Connect a new github account' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Install github App' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Authorize GitHub for user-scoped App access' }));
    expect(authorize).toHaveBeenCalledOnce();
  });

  it('displays discovered installations without an actionable Link when no signer is configured', () => {
    const link = vi.fn();
    render(
      <ThemeContext.Provider value={{ theme: 'light', toggleTheme: vi.fn() }}>
        <GithubInstallationsModal
          show
          installations={[{ id: 123, accountLogin: 'example', accountType: 'User' }]}
          connected={[]}
          linkingInstallationId={null}
          canLink={false}
          onClose={vi.fn()}
          onLink={link}
        />
      </ThemeContext.Provider>
    );
    const button = screen.getByRole('button', { name: 'Link example' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(link).not.toHaveBeenCalled();
    expect(screen.getByText('GitHub App installation linking is unavailable on this server.')).toBeInTheDocument();
  });

});
