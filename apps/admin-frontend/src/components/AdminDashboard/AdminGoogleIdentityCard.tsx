import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import GoogleIcon from '@mui/icons-material/Google';
import { GoogleIdentityButton, type GoogleIdentityChallenge } from '@gaia-framework/auth-ui';
import { useAuth } from '../../hooks/useAuth';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import { ApiClientError, completePasskeyStepUpFlow, type AuthCapabilities } from '../../services/AuthService';
import type { UserIdentitySummary } from '../../services/UserService';
import { isPasskeySupported, verifyWithPasskey } from '../../lib/auth/passkeys';

type IdentityOperation = 'link' | 'unlink';

interface Props {
  identities: UserIdentitySummary[];
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => Promise<void>;
  onReauthenticate: () => Promise<void>;
}

const getGoogleLinkError = (error: unknown) => {
  if (!(error instanceof ApiClientError)) return 'Google could not be linked. Please try again.';
  if (error.status && error.status >= 500) return 'GAIA could not complete Google linking. Try again later.';
  switch (error.code) {
    case 'assurance_required': return 'Recent sign-in is required to manage linked identities. Verify your identity to continue.';
    case 'identity_link_conflict': return 'This Google identity is already linked to another GAIA account.';
    case 'google_account_not_allowed': return 'This Google account is not allowed for this GAIA deployment. Choose an allowed account.';
    case 'google_hosted_domain_not_allowed': return 'Choose an account from an allowed Google Workspace domain.';
    case 'google_authentication_failed': return 'GAIA could not verify the Google credential. Choose the account again.';
    case 'invalid_google_challenge':
    case 'google_challenge_mismatch':
    case 'google_challenge_replayed': return 'This Google linking attempt is no longer valid. Select Link Google and try again.';
    default: return error.message || 'Google could not be linked. Please try again.';
  }
};

export default function AdminGoogleIdentityCard({ identities, disabled, onBusyChange, onRefresh, onReauthenticate }: Readonly<Props>) {
  const { accessToken, currentUser } = useAuth();
  const { authService, userService } = useServices();
  const { theme } = useTheme();
  const [google, setGoogle] = useState<AuthCapabilities['methods']['google'] | null>(null);
  const [capabilitiesLoading, setCapabilitiesLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pendingLink, setPendingLink] = useState<{ token: string; attempt: number } | null>(null);
  const linkRef = useRef(pendingLink);
  const attemptRef = useRef(0);
  const busyRef = useRef(false);
  const busyChangeRef = useRef(onBusyChange);
  const [busy, setBusy] = useState(false);
  const [pendingUnlink, setPendingUnlink] = useState<UserIdentitySummary | null>(null);
  const [requiresVerification, setRequiresVerification] = useState<IdentityOperation | null>(null);
  const canLink = Boolean(google?.enabled && google.clientId);
  const hasPasskeys = (currentUser?.authenticators ?? []).some(item => item.type === 'webauthn');

  useEffect(() => {
    let cancelled = false;
    void authService.getCapabilities().then(capabilities => {
      if (!cancelled) setGoogle(capabilities.methods.google);
    }).catch(() => {
      if (!cancelled) setError('Google sign-in availability could not be loaded. Refresh Security to try again.');
    }).finally(() => {
      if (!cancelled) setCapabilitiesLoading(false);
    });
    return () => { cancelled = true; linkRef.current = null; };
  }, [authService]);

  useEffect(() => {
    busyChangeRef.current = onBusyChange;
    onBusyChange(busy || Boolean(pendingLink));
  }, [busy, onBusyChange, pendingLink]);

  useEffect(() => () => busyChangeRef.current(false), []);

  const clearLink = useCallback(() => {
    linkRef.current = null;
    setPendingLink(null);
  }, []);

  const runOperation = async (operation: IdentityOperation, verify = false) => {
    if (busyRef.current || disabled || (operation === 'link' && !canLink)) return;
    if (operation === 'unlink' && !pendingUnlink) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      let passkeyVerificationToken: string | undefined;
      if (verify) {
        if (!isPasskeySupported()) throw new Error('Passkeys are not supported in this browser. Sign in again to continue.');
        const result = await completePasskeyStepUpFlow(authService, 'identity_linking', {
          accessToken: accessToken || undefined,
          verifyWithPasskeyImpl: verifyWithPasskey,
        });
        passkeyVerificationToken = result.verificationToken;
      }
      if (operation === 'link') {
        const result = await authService.createIdentityLinkToken('google', {
          accessToken: accessToken || undefined,
          redirectUri: `${window.location.origin}${import.meta.env.BASE_URL}security`,
          passkeyVerificationToken,
        });
        if (result.flow !== 'native_credential') throw new Error('Google returned an unsupported linking flow.');
        const nextLink = { token: result.linkToken, attempt: ++attemptRef.current };
        linkRef.current = nextLink;
        setPendingLink(nextLink);
      } else if (pendingUnlink) {
        await userService.unlinkIdentity(pendingUnlink.id, accessToken || undefined, passkeyVerificationToken);
        setPendingUnlink(null);
        await onRefresh();
        setSuccess('Google sign-in method unlinked.');
      }
      setRequiresVerification(null);
    } catch (failure) {
      if (failure instanceof ApiClientError && failure.code === 'assurance_required') setRequiresVerification(operation);
      setError(verify && !(failure instanceof ApiClientError) && failure instanceof Error ? failure.message : getGoogleLinkError(failure));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const createChallenge = useCallback(() => {
    if (!pendingLink || linkRef.current !== pendingLink) throw new Error('Google link authorization is missing.');
    return authService.createGoogleChallenge('identity_link', {
      authorizationToken: pendingLink.token,
      accessToken: accessToken || undefined,
    });
  }, [accessToken, authService, pendingLink]);

  const completeLink = useCallback(async (credential: string, challenge: GoogleIdentityChallenge) => {
    // A provider popup can return after cancellation or after a newer attempt starts.
    if (!pendingLink || linkRef.current !== pendingLink || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await authService.completeGoogle({
        purpose: 'identity_link', challengeToken: challenge.challengeToken, nonce: challenge.nonce,
        credential, authorizationToken: pendingLink.token, accessToken: accessToken || undefined,
      });
      clearLink();
      setError(null);
      await onRefresh();
      setSuccess('Google linked successfully.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [accessToken, authService, clearLink, onRefresh, pendingLink]);

  const handleGoogleError = useCallback((failure: unknown) => {
    if (!pendingLink || linkRef.current !== pendingLink) return;
    clearLink();
    setError(getGoogleLinkError(failure));
    if (failure instanceof ApiClientError && failure.code === 'assurance_required') setRequiresVerification('link');
  }, [clearLink, pendingLink]);

  const verificationActions = requiresVerification && (
    <div className="admin-google-identity__actions">
      {hasPasskeys && isPasskeySupported() && <Button disabled={busy || disabled} onClick={() => void runOperation(requiresVerification, true)}>Verify with passkey</Button>}
      <Button disabled={busy || disabled} onClick={() => void onReauthenticate()}>Sign in again</Button>
    </div>
  );

  return (
    <article className="admin-security-identities-provider-card" aria-label="Google sign-in methods">
      <div className="admin-security-identities-provider-card__header">
        <div className="admin-security-identities-provider-card__intro">
          <div className="admin-security-identities-provider-card__provider-row">
            <span className="admin-security-identities-provider-card__logo" aria-hidden="true"><GoogleIcon /></span>
            <div>
              <h4 className="admin-security-identities-provider-card__title">Google</h4>
              <div className="admin-security-identities-provider-card__badge">{identities.length ? `${identities.length} linked` : canLink ? 'Ready to link' : capabilitiesLoading ? 'Loading availability…' : 'Unavailable'}</div>
            </div>
          </div>
          <p className="admin-security-identities-provider-card__copy">Add a Google account as another sign-in method for this same GAIA administrator account.</p>
        </div>
        {!pendingLink && <Button className="admin-security-action-button admin-security-action-button--primary" variant="contained" size="small" disabled={busy || disabled || !canLink} onClick={() => void runOperation('link')}>
          {busy && !pendingUnlink ? 'Connecting…' : identities.length ? 'Add another Google' : 'Link Google'}
        </Button>}
      </div>
      {!pendingUnlink && error && <Alert severity="error" sx={{ mb: 2 }}>{error}{verificationActions}</Alert>}
      {success && <Alert severity="success" sx={{ mb: 2 }}>{success}</Alert>}
      {pendingLink && google?.clientId && <div className="admin-google-identity__chooser">
        <GoogleIdentityButton clientId={google.clientId} challengeScope={`admin-identity-link-${pendingLink.attempt}`}
          createChallenge={createChallenge} complete={completeLink} onError={handleGoogleError} theme={theme} appearance="admin" disabled={busy || disabled} />
        <Button disabled={busy} onClick={clearLink}>Cancel linking</Button>
      </div>}
      {identities.length ? <ul className="admin-security-identities-provider-card__list">
        {identities.map(identity => <li key={identity.id} className="admin-security-identities-provider-card__item">
          <div className="admin-security-identities-provider-card__meta">
            <strong>{identity.providerDisplayName || identity.email || identity.providerUserId}</strong>
            <span>{identity.email || identity.providerUserId}</span>
            <span>{identity.verifiedAt ? 'Verified sign-in method' : 'Linked sign-in method'}</span>
          </div>
          <Button className="admin-security-action-button admin-security-action-button--danger" variant="outlined" color="error" size="small" disabled={busy || disabled || Boolean(pendingLink)} onClick={() => { setPendingUnlink(identity); setError(null); setSuccess(null); setRequiresVerification(null); }}>Unlink</Button>
        </li>)}
      </ul> : <div className="admin-security-identities-provider-card__empty">{canLink || capabilitiesLoading ? 'No Google sign-in methods linked yet.' : 'Google sign-in is unavailable for this deployment.'}</div>}
      <Dialog open={Boolean(pendingUnlink)} onClose={() => { if (!busy) { setPendingUnlink(null); setRequiresVerification(null); setError(null); } }} fullWidth maxWidth="sm">
        <DialogTitle>Unlink Google sign-in method</DialogTitle>
        <DialogContent dividers>
          <p>Remove <strong>{pendingUnlink?.providerDisplayName || pendingUnlink?.email || pendingUnlink?.providerUserId}</strong> from this GAIA account?</p>
          {error && <Alert severity="error">{error}{verificationActions}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={() => { setPendingUnlink(null); setRequiresVerification(null); setError(null); }}>Cancel</Button>
          <Button color="error" variant="contained" disabled={busy || disabled} onClick={() => void runOperation('unlink')}>{busy ? 'Unlinking…' : 'Unlink'}</Button>
        </DialogActions>
      </Dialog>
    </article>
  );
}
