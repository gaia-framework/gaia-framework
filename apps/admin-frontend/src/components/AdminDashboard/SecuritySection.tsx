import React, { useCallback, useEffect, useState } from 'react';
import { AdminPageHeader } from './AdminPresentation';
import { Alert } from 'react-bootstrap';
import { Button } from '@mui/material';
import { useAuth } from '../../hooks/useAuth';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import { ensureMsalInitialized, msalClient, presentMicrosoftAuthenticationError, resolveMicrosoftAuthority } from '../../lib/auth/msalClient';
import { config } from '../../config/config';
import { persistCurrentRouteAsPostLoginRedirect } from '../../services/AuthService';
import {
  ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY,
  ADMIN_SECURITY_RETURN_ROUTE,
  createAdminCredentialReauthenticationUrl,
} from '../../utils/credentialReauthentication';
import type { UserIdentitySummary } from '../../services/UserService';
import AdminCredentialSecurityPanel from './AdminCredentialSecurityPanel';
import AdminGoogleIdentityCard from './AdminGoogleIdentityCard';
import AdminConfirmationDialog from './AdminConfirmationDialog';
import AuthorizationSessionsPanel from './AuthorizationSessionsPanel';
import logger from '../../utils/logger';
import './SecuritySection.css';
import { AccountEmailChangeCard, SignedInAccountSummary } from '@gaia-framework/auth-ui';
import type { AccountEmailChangeStatus } from '../../services/UserService';
import { completePasskeyStepUpFlow } from '../../services/AuthService';
import { isPasskeySupported, verifyWithPasskey } from '../../lib/auth/passkeys';

const MICROSOFT_LOGO_SRC = `${import.meta.env.BASE_URL}microsoft_logo.svg`;
const APPLE_LOGO_SRC = `${import.meta.env.BASE_URL}apple-logo.svg`;

const formatLinkedDate = (value?: string) => {
  if (!value) {
    return 'Recently linked';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Recently linked';
  }

  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  }).format(date);
};

const formatLinkedMethodLabel = (count: number) => {
  return `${count} linked ${count === 1 ? 'method' : 'methods'}`;
};

interface SecuritySectionProps {
  openPasskeySetup?: boolean;
  onClosePasskeySetup?: () => void;
  onLogout: () => Promise<void> | void;
}

const SecuritySection: React.FC<SecuritySectionProps> = ({ onLogout, openPasskeySetup, onClosePasskeySetup }) => {
  const { accessToken, clearAuthState, currentUser, setCurrentUser } = useAuth();
  const { authService, userService } = useServices();
  const { theme } = useTheme();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [identityAction, setIdentityAction] = useState<'msentra' | 'apple' | null>(null);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [identityPendingUnlink, setIdentityPendingUnlink] = useState<UserIdentitySummary | null>(null);
  const [unlinkLoading, setUnlinkLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [emailChangeLoading, setEmailChangeLoading] = useState(true);
  const [emailChange, setEmailChange] = useState<AccountEmailChangeStatus>({ availability: 'available', status: 'none', eligibleEmails: [] });

  const loadCurrentUser = useCallback(async () => {
    setLoading(true);
    setEmailChangeLoading(true);
    setError(null);
    try {
      const [user, accountEmailChangeStatus] = await Promise.all([
        userService.getMe(accessToken || undefined),
        userService.getAccountEmailChangeStatus(accessToken || undefined),
      ]);
      setCurrentUser(user);
      setEmailChange(accountEmailChangeStatus);
    } catch (loadError) {
      logger.error('Failed to load admin security settings:', loadError);
      setError(loadError instanceof Error ? loadError.message : 'Failed to load admin security settings.');
    } finally {
      setLoading(false);
      setEmailChangeLoading(false);
    }
  }, [accessToken, setCurrentUser, userService]);

  useEffect(() => {
    void loadCurrentUser();
  }, [loadCurrentUser]);

  const handleCredentialReauthentication = useCallback(async () => {
    sessionStorage.setItem(ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY, ADMIN_SECURITY_RETURN_ROUTE);

    try {
      await authService.logout();
    } catch {
      // Clearing the local session still prevents reuse of stale credentials.
    }

    clearAuthState();
    window.location.assign(createAdminCredentialReauthenticationUrl(ADMIN_SECURITY_RETURN_ROUTE));
  }, [authService, clearAuthState]);

  const microsoftIdentities = (currentUser?.identities ?? []).filter((identity) => identity.provider === 'msentra');
  const appleIdentities = (currentUser?.identities ?? []).filter((identity) => identity.provider === 'apple');
  const googleIdentities = (currentUser?.identities ?? []).filter((identity) => identity.provider === 'google');
  const linkedIdentityCount = microsoftIdentities.length + appleIdentities.length + googleIdentities.length;

  const handleLinkIdentity = useCallback(async (provider: 'msentra' | 'apple') => {
    setIdentityAction(provider);
    setIdentityError(null);

    try {
      const currentRoute = persistCurrentRouteAsPostLoginRedirect(ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY);
      const redirectUri = `${window.location.origin}${currentRoute}`;
      const result = await authService.createIdentityLinkToken(provider, {
        accessToken: accessToken || undefined,
        redirectUri,
      });

      if (provider === 'msentra') {
        if (result.flow !== 'native_credential') {
          throw new Error('Microsoft Account Access returned an unsupported link flow.');
        }
        sessionStorage.setItem('gaia.identity_link.msentra', result.linkToken);

        await ensureMsalInitialized();
        const capabilities = await authService.getCapabilities();
        await msalClient.loginRedirect({
          scopes: config.scopes,
          authority: resolveMicrosoftAuthority(capabilities.methods.microsoft.authority),
          prompt: 'select_account',
        });
        return;
      }

      if (result.flow !== 'provider_redirect') {
        throw new Error('Missing Apple authorization URL.');
      }

      window.location.assign(result.authorizationUrl);
    } catch (loadError) {
      const microsoftFailure = provider === 'msentra'
        ? presentMicrosoftAuthenticationError(loadError)
        : null;
      logger.error(`Failed to start ${provider} identity linking.`, {
        category: microsoftFailure?.code ?? 'provider_flow_failed',
      });
      setIdentityError(microsoftFailure?.message ?? (loadError instanceof Error ? loadError.message : `Failed to link ${provider}.`));
    } finally {
      setIdentityAction(null);
    }
  }, [accessToken, authService]);

  const handleUnlinkIdentity = useCallback(async () => {
    if (!identityPendingUnlink) {
      return;
    }

    setUnlinkLoading(true);
    setIdentityError(null);
    try {
      await userService.unlinkIdentity(identityPendingUnlink.id, accessToken || undefined);
      setIdentityPendingUnlink(null);
      await loadCurrentUser();
    } catch (loadError) {
      logger.error('Failed to unlink first-party identity:', loadError);
      setIdentityError(loadError instanceof Error ? loadError.message : 'Failed to unlink sign-in method.');
    } finally {
      setUnlinkLoading(false);
    }
  }, [accessToken, identityPendingUnlink, loadCurrentUser, userService]);

  return (
    <div className={`admin-security-layout ${theme}`}>
      <AdminPageHeader title="Security" description="Manage your sign-in methods, account recovery, and active sessions." />
      {error ? <Alert variant="danger">{error}</Alert> : null}
      {identityError ? <Alert variant="danger">{identityError}</Alert> : null}
      <SignedInAccountSummary
        name={currentUser?.name}
        email={currentUser?.email}
        className="admin-security-current-account"
      />
      <AccountEmailChangeCard
        currentEmail={currentUser?.email}
        pending={emailChange}
        theme={theme}
        loading={emailChangeLoading}
        canUsePassword={(currentUser?.identities ?? []).some(identity => identity.provider === 'email' && Boolean(identity.verifiedAt))}
        canUsePasskey={(currentUser?.authenticators ?? []).some(authenticator => authenticator.type === 'webauthn')}
        onRequest={async input => setEmailChange(await userService.requestAccountEmailChange(input, accessToken || undefined))}
        onPasskeyVerification={async () => {
          if (!isPasskeySupported()) throw new Error('This browser does not support passkeys.');
          const completion = await completePasskeyStepUpFlow(authService, 'account_email_change', {
            accessToken: accessToken || undefined,
            verifyWithPasskeyImpl: verifyWithPasskey,
          });
          return completion.verificationToken;
        }}
        onReauthenticate={handleCredentialReauthentication}
        onResend={async () => setEmailChange(await userService.resendAccountEmailChange(accessToken || undefined))}
        onCancel={async () => {
          await userService.cancelAccountEmailChange(accessToken || undefined);
          setEmailChange({ availability: emailChange.availability, status: 'none', eligibleEmails: emailChange.eligibleEmails });
        }}
      />
      <AdminCredentialSecurityPanel
        authService={authService}
        userService={userService}
        accessToken={accessToken || undefined}
        user={currentUser}
        theme={theme}
        loading={loading}
        error={error}
        passkeyEnabled={config.gaiaAuthPasskeyEnabled}
        openPasskeySetup={openPasskeySetup}
        onClosePasskeySetup={onClosePasskeySetup}
        totpEnabled={config.gaiaAuthTotpEnabled}
        emailSignInEnabled={config.gaiaAuthEmailEnabled}
        onRefreshUser={loadCurrentUser}
        onLogout={onLogout}
        onReauthenticate={() => void handleCredentialReauthentication()}
      />

      <AuthorizationSessionsPanel onLogout={onLogout} />

      <section className="admin-security-identities-card">
        <div className="admin-security-identities-card__header">
          <div className="admin-security-identities-card__intro">
            <div className="admin-security-identities-card__eyebrow">First-Party Identity Linking</div>
            <h3 className="admin-security-identities-card__title">Federated Sign-In Methods</h3>
            <p className="admin-security-identities-card__copy">
              Additional first-party identity providers connected to this same GAIA administrator account.
            </p>
          </div>
          <div className="admin-security-identities-summary-card" aria-label="Federated sign-in summary">
            <div className="admin-security-identities-summary-card__icon">ID</div>
            <div className="admin-security-identities-summary-card__stack">
              <div className="admin-security-identities-summary-card__count">{formatLinkedMethodLabel(linkedIdentityCount)}</div>
              <div className="admin-security-identities-summary-card__text">
                {linkedIdentityCount > 0 ? 'Available as first-party admin sign-in methods' : 'Link an available provider below'}
              </div>
            </div>
          </div>
        </div>

        <div className="admin-security-identities-grid">
          <article className="admin-security-identities-provider-card">
            <div className="admin-security-identities-provider-card__header">
              <div className="admin-security-identities-provider-card__intro">
                <div className="admin-security-identities-provider-card__provider-row">
                  <span className="admin-security-identities-provider-card__logo" aria-hidden="true">
                    <img src={MICROSOFT_LOGO_SRC} alt="" />
                  </span>
                  <div>
                    <h4 className="admin-security-identities-provider-card__title">Microsoft</h4>
                    <div className="admin-security-identities-provider-card__badge">
                      {microsoftIdentities.length > 0 ? `${microsoftIdentities.length} linked` : 'Ready to link'}
                    </div>
                  </div>
                </div>
                <p className="admin-security-identities-provider-card__copy">Microsoft identities attached to this account for administrator sign-in and continuity.</p>
              </div>
              <Button className="admin-security-action-button admin-security-action-button--primary" variant="contained" size="small" disabled={Boolean(identityAction) || unlinkLoading || googleBusy} onClick={() => void handleLinkIdentity('msentra')}>
                {identityAction === 'msentra' ? 'Linking...' : microsoftIdentities.length > 0 ? 'Add Another' : 'Link Microsoft'}
              </Button>
            </div>
            {microsoftIdentities.length > 0 ? (
              <ul className="admin-security-identities-provider-card__list">
                {microsoftIdentities.map((identity) => (
                  <li key={identity.id} className="admin-security-identities-provider-card__item">
                    <div className="admin-security-identities-provider-card__meta">
                      <strong>{identity.providerDisplayName || identity.email || identity.providerUserId}</strong>
                      <span>{identity.email || identity.providerUserId}</span>
                      <div className="admin-security-identities-provider-card__metric-row">
                        <span className="admin-security-identities-provider-card__metric-label">Linked</span>
                        <span className="admin-security-identities-provider-card__metric-value">{formatLinkedDate(identity.createdAt)}</span>
                      </div>
                    </div>
                    <Button className="admin-security-action-button admin-security-action-button--danger" variant="outlined" color="error" size="small" disabled={unlinkLoading || googleBusy} onClick={() => { setIdentityError(null); setIdentityPendingUnlink(identity); }}>
                      Unlink
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="admin-security-identities-provider-card__empty">No Microsoft sign-in methods linked yet.</div>
            )}
          </article>

          <article className="admin-security-identities-provider-card">
            <div className="admin-security-identities-provider-card__header">
              <div className="admin-security-identities-provider-card__intro">
                <div className="admin-security-identities-provider-card__provider-row">
                  <span className="admin-security-identities-provider-card__logo" aria-hidden="true">
                    <img src={APPLE_LOGO_SRC} alt="" />
                  </span>
                  <div>
                    <h4 className="admin-security-identities-provider-card__title">Apple</h4>
                    <div className="admin-security-identities-provider-card__badge">
                      {appleIdentities.length > 0 ? `${appleIdentities.length} linked` : 'Ready to link'}
                    </div>
                  </div>
                </div>
                <p className="admin-security-identities-provider-card__copy">Apple identities attached as an additional first-party sign-in path for this account.</p>
              </div>
              <Button className="admin-security-action-button admin-security-action-button--primary" variant="contained" size="small" disabled={Boolean(identityAction) || unlinkLoading || googleBusy} onClick={() => void handleLinkIdentity('apple')}>
                {identityAction === 'apple' ? 'Linking...' : appleIdentities.length > 0 ? 'Add Another' : 'Link Apple'}
              </Button>
            </div>
            {appleIdentities.length > 0 ? (
              <ul className="admin-security-identities-provider-card__list">
                {appleIdentities.map((identity) => (
                  <li key={identity.id} className="admin-security-identities-provider-card__item">
                    <div className="admin-security-identities-provider-card__meta">
                      <strong>{identity.providerDisplayName || identity.email || identity.providerUserId}</strong>
                      <span>{identity.email || identity.providerUserId}</span>
                      <div className="admin-security-identities-provider-card__metric-row">
                        <span className="admin-security-identities-provider-card__metric-label">Linked</span>
                        <span className="admin-security-identities-provider-card__metric-value">{formatLinkedDate(identity.createdAt)}</span>
                      </div>
                    </div>
                    <Button className="admin-security-action-button admin-security-action-button--danger" variant="outlined" color="error" size="small" disabled={unlinkLoading || googleBusy} onClick={() => { setIdentityError(null); setIdentityPendingUnlink(identity); }}>
                      Unlink
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="admin-security-identities-provider-card__empty">No Apple sign-in methods linked yet.</div>
            )}
          </article>
          <AdminGoogleIdentityCard
            identities={googleIdentities}
            disabled={Boolean(identityAction) || unlinkLoading || Boolean(identityPendingUnlink)}
            onBusyChange={setGoogleBusy}
            onRefresh={loadCurrentUser}
            onReauthenticate={handleCredentialReauthentication}
          />
        </div>
      </section>

      <AdminConfirmationDialog open={identityPendingUnlink !== null} title="Unlink sign-in method" confirmLabel="Unlink"
        busy={unlinkLoading} error={identityError} onCancel={() => setIdentityPendingUnlink(null)} onConfirm={() => void handleUnlinkIdentity()}>
        Remove <strong>{identityPendingUnlink?.email || identityPendingUnlink?.providerDisplayName || identityPendingUnlink?.providerUserId}</strong>
        {' '}from this GAIA account? You will no longer be able to sign in with this linked identity.
      </AdminConfirmationDialog>
    </div>
  );
};

export default SecuritySection;
