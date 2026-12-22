import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeContext } from '../../../../../contexts/ThemeContext';
import { getProviderInfo } from '../providerDisplay';
import type { AvailableIntegration } from '../types';
import GithubInstallationsModal from '../modals/GithubInstallationsModal';
import ProviderDetails from './ProviderDetails';

function renderProvider(options: Partial<AvailableIntegration>) {
  const actions = {
    onConnect: vi.fn(),
    onInstallApp: vi.fn(),
    onEnableGithubDiscovery: vi.fn(),
    onListInstallations: vi.fn(),
    onSetPrimary: vi.fn(),
    onRequestDisconnect: vi.fn(),
  };

  render(
    <ProviderDetails
      integration={{ provider: 'github', enabled: true, ...options }}
      providerInfo={getProviderInfo('github')}
      accounts={[]}
      discoveryAccounts={[]}
      actionLoading={null}
      {...actions}
    />
  );

  return actions;
}

describe('configured GitHub authorization actions', () => {
  afterEach(cleanup);

  it('distinguishes the personal OAuth client from GitHub App discovery', () => {
    const actions = renderProvider({ supportsOAuthFlow: true, supportsAppInstallFlow: true, supportsAppOAuthFlow: true });

    const app = screen.getByRole('button', { name: 'Authorize GitHub App' });
    const personal = screen.getByRole('button', { name: 'Connect via OAuth' });
    expect(app).toHaveAccessibleDescription(/find existing installations/);
    expect(personal).toHaveAccessibleDescription(/without installing the app/);
    expect(app).toHaveClass('btn-primary');
    expect(personal).toHaveClass('btn-outline-secondary');

    fireEvent.click(app);
    expect(actions.onEnableGithubDiscovery).toHaveBeenCalledOnce();
    expect(actions.onConnect).not.toHaveBeenCalled();

    fireEvent.click(personal);
    expect(actions.onConnect).toHaveBeenCalledWith('github');
    expect(actions.onEnableGithubDiscovery).toHaveBeenCalledOnce();
  });

  it('offers App authorization and installation without a legacy Connect action', () => {
    const actions = renderProvider({ supportsOAuthFlow: false, supportsAppInstallFlow: true });

    expect(screen.queryByRole('button', { name: /Connect/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Authorize GitHub App' }));
    expect(actions.onEnableGithubDiscovery).toHaveBeenCalledOnce();
    expect(actions.onConnect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Install App' }));
    expect(actions.onInstallApp).toHaveBeenCalledWith('github');
  });

  it('keeps OAuth-only Connect and hides unavailable App actions', () => {
    renderProvider({ supportsAppInstallFlow: false });

    expect(screen.getByRole('button', { name: 'Connect account' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'GitHub App access' })).toBeNull();
  });

  it('does not reintroduce legacy Connect through the empty-account panel', () => {
    renderProvider({ supportsOAuthFlow: false });

    expect(screen.getByText('No accounts connected.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps App-user authorization reachable without a server installation signer', () => {
    const actions = renderProvider({ supportsOAuthFlow: false, supportsAppInstallFlow: false, supportsAppOAuthFlow: true });

    expect(screen.queryByRole('button', { name: /Connect|Install App/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Authorize GitHub App' }));
    expect(actions.onEnableGithubDiscovery).toHaveBeenCalledOnce();
  });

  it('keeps direct OAuth prominent when the server can discover but cannot link installations', () => {
    renderProvider({ supportsOAuthFlow: true, supportsAppOAuthFlow: true, supportsAppInstallationLink: false });

    expect(screen.getByRole('button', { name: 'Connect via OAuth' })).toHaveClass('btn-primary');
    expect(screen.getByRole('button', { name: 'Authorize GitHub App' })).toHaveAccessibleDescription(/Linking is disabled/);
  });

  it('respects explicit discovery opt-out even when installations are enabled', () => {
    renderProvider({ supportsAppInstallFlow: true, supportsAppOAuthFlow: false });

    expect(screen.queryByRole('button', { name: /Authorize GitHub/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Install App' })).toBeEnabled();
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
