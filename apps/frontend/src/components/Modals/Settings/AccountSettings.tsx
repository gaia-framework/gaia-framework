import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import { useAuth } from '../../../hooks';
import { useServices } from '../../../hooks/useServices';
import { useTheme } from '../../../hooks/useTheme';
import { completePasskeyStepUpFlow } from '../../../services/AuthService';
import logger from '../../../utils/logger';
import DuplicateAccountResolution from './DuplicateAccountResolution';
import type { CurrentUser } from '../../../services/UserService';
import type { AuthCapabilities, CompleteSelfServiceVerificationResponse, CompleteTotpStepUpResponse, GoogleAuthChallengeResponse, StartTotpStepUpResponse } from '../../../services/AuthService';
import './AccountSettings.css';
import { isPasskeySupported, verifyWithPasskey } from '../../../lib/auth/passkeys';
import { ensureMsalInitialized, msalClient, resolveMicrosoftAuthority } from '../../../lib/auth/msalClient';
import { config } from '../../../config/config';
import {
  SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_REDIRECT_PENDING_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY,
} from '../../../constants/selfServiceVerification';
import { POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY } from '../../../constants/postLogout';
import { GoogleIdentityButton } from '@gaia-framework/auth-ui';

const DELETE_CONFIRMATION_TEXT = 'DELETE MY ACCOUNT';
type PasskeyVerificationAction = 'account_deletion' | 'duplicate_resolution';
type TotpVerificationAction = 'account_deletion' | 'account_email_change' | 'duplicate_resolution';

const clearPendingFederatedVerificationAttempt = () => {
  sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_REDIRECT_PENDING_STORAGE_KEY);
  sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY);
  sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY);
};

type FederatedVerificationProvider = 'msentra' | 'apple' | 'google';

const formatFederatedProviderLabel = (provider: FederatedVerificationProvider) => {
  if (provider === 'msentra') return 'Microsoft';
  if (provider === 'google') return 'Google';
  return 'Apple';
};

const AccountSettings: React.FC = () => {
  const { accessToken, logout } = useAuth();
  const { authService, userService } = useServices();
  const { theme } = useTheme();
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [confirmationText, setConfirmationText] = useState('');
  const [loading, setLoading] = useState(false);
  const [verificationInProgress, setVerificationInProgress] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [verificationToken, setVerificationToken] = useState<string | null>(null);
  const [verificationExpiresAt, setVerificationExpiresAt] = useState<string | null>(null);
  const [verificationProvider, setVerificationProvider] = useState<FederatedVerificationProvider | null>(null);
  const [verificationProviderUserId, setVerificationProviderUserId] = useState<string | null>(null);
  const [passkeyVerificationToken, setPasskeyVerificationToken] = useState<string | null>(null);
  const [passkeyVerificationExpiresAt, setPasskeyVerificationExpiresAt] = useState<string | null>(null);
  const [passkeyVerificationAction, setPasskeyVerificationAction] = useState<PasskeyVerificationAction | null>(null);
  const [passkeyVerificationInProgress, setPasskeyVerificationInProgress] = useState(false);
  const [totpVerificationToken, setTotpVerificationToken] = useState<string | null>(null);
  const [totpVerificationExpiresAt, setTotpVerificationExpiresAt] = useState<string | null>(null);
  const [totpVerificationAction, setTotpVerificationAction] = useState<TotpVerificationAction | null>(null);
  const [totpVerificationInProgress, setTotpVerificationInProgress] = useState(false);
  const [showTotpModal, setShowTotpModal] = useState(false);
  const [totpChallenge, setTotpChallenge] = useState<StartTotpStepUpResponse | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [totpError, setTotpError] = useState<string | null>(null);
  const [totpMethod, setTotpMethod] = useState<CompleteTotpStepUpResponse['method'] | null>(null);
  const [capabilities, setCapabilities] = useState<AuthCapabilities | null>(null);
  const [pendingGoogleVerificationChallenge, setPendingGoogleVerificationChallenge] = useState<string | null>(null);

  const loadUser = useCallback(async () => {
    try {
      const user = await userService.getMe(accessToken || undefined);
      setCurrentUser(user);
    } catch (loadError) {
      logger.error('Failed to load account settings:', loadError);
    }
  }, [accessToken, userService]);

  useEffect(() => {
    void loadUser();
  }, [loadUser]);

  useEffect(() => {
    let cancelled = false;
    void authService.getCapabilities()
      .then(value => {
        if (!cancelled) setCapabilities(value);
      })
      .catch(loadError => logger.error('Failed to load authentication capabilities:', loadError));
    return () => { cancelled = true; };
  }, [authService]);

  useEffect(() => {
    const storedToken = sessionStorage.getItem(SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY);
    const storedProvider = sessionStorage.getItem(SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY) as FederatedVerificationProvider | null;
    const storedProviderUserId = sessionStorage.getItem(SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY);
    const storedExpiresAt = sessionStorage.getItem(SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY);

    if (!storedToken || !storedProvider || !storedExpiresAt) {
      setVerificationToken(null);
      setVerificationProvider(null);
      setVerificationProviderUserId(null);
      setVerificationExpiresAt(null);
      return;
    }

    if (new Date(storedExpiresAt).getTime() <= Date.now()) {
      sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY);
      sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY);
      sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY);
      setVerificationToken(null);
      setVerificationProvider(null);
      setVerificationProviderUserId(null);
      setVerificationExpiresAt(null);
      return;
    }

    setVerificationToken(storedToken);
    setVerificationProvider(storedProvider);
    setVerificationProviderUserId(storedProviderUserId);
    setVerificationExpiresAt(storedExpiresAt);
  }, [currentUser]);

  useEffect(() => {
    const resetAbandonedFederatedVerification = () => {
      const hasPendingRedirect = sessionStorage.getItem(SELF_SERVICE_VERIFICATION_REDIRECT_PENDING_STORAGE_KEY) === 'true';
      const hasCompletedVerification = Boolean(sessionStorage.getItem(SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY));

      if (!hasPendingRedirect || hasCompletedVerification) {
        return;
      }

      clearPendingFederatedVerificationAttempt();
      setVerificationInProgress(false);
    };

    const handlePageShow = () => {
      resetAbandonedFederatedVerification();
    };

    resetAbandonedFederatedVerification();
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, []);

  const hasEmailIdentity = currentUser?.identities.some((identity) => identity.provider === 'email') ?? false;
  const hasPasskey = (currentUser?.authenticators ?? []).some((authenticator) => authenticator.type === 'webauthn');
  const hasTotp = config.gaiaAuthTotpEnabled && (currentUser?.authenticators ?? []).some((authenticator) => authenticator.type === 'totp');
  const federatedIdentities = currentUser?.identities.filter(
    (identity) => identity.provider === 'msentra' || identity.provider === 'apple' || identity.provider === 'google',
  ) ?? [];
  const federatedVerificationProviders = Array.from(
    new Set(federatedIdentities.map((identity) => identity.provider as FederatedVerificationProvider)),
  );
  const federatedVerificationProvider = federatedVerificationProviders[0];
  const hasValidFederatedVerification = Boolean(
    !hasEmailIdentity
      && verificationToken
      && verificationProvider
      && federatedIdentities.some(
        (identity) => identity.provider === verificationProvider
          && (!verificationProviderUserId || identity.providerUserId === verificationProviderUserId),
      ),
  );
  const hasFreshPasskeyVerification = Boolean(
    passkeyVerificationToken
      && passkeyVerificationExpiresAt
      && new Date(passkeyVerificationExpiresAt).getTime() > Date.now()
  );
  const hasValidDeletionPasskeyVerification = hasFreshPasskeyVerification && passkeyVerificationAction === 'account_deletion';
  const hasValidDuplicatePasskeyVerification = hasFreshPasskeyVerification && passkeyVerificationAction === 'duplicate_resolution';
  const deletionPasskeyVerificationExpiresAt = hasValidDeletionPasskeyVerification ? passkeyVerificationExpiresAt : null;
  const duplicatePasskeyVerificationExpiresAt = hasValidDuplicatePasskeyVerification ? passkeyVerificationExpiresAt : null;
  const hasFreshTotpVerification = Boolean(
    totpVerificationToken
      && totpVerificationExpiresAt
      && new Date(totpVerificationExpiresAt).getTime() > Date.now()
  );
  const hasValidDeletionTotpVerification = hasFreshTotpVerification && totpVerificationAction === 'account_deletion';
  const hasValidDuplicateTotpVerification = hasFreshTotpVerification && totpVerificationAction === 'duplicate_resolution';
  const deletionTotpVerificationExpiresAt = hasValidDeletionTotpVerification ? totpVerificationExpiresAt : null;
  const duplicateTotpVerificationExpiresAt = hasValidDuplicateTotpVerification ? totpVerificationExpiresAt : null;

  const handleStartFederatedVerification = useCallback(async (provider: FederatedVerificationProvider) => {
    const resolvedUser = currentUser ?? await userService.getMe(accessToken || undefined);
    if (resolvedUser && resolvedUser !== currentUser) {
      setCurrentUser(resolvedUser);
    }

    const hasLinkedProvider = resolvedUser?.identities.some((identity) => identity.provider === provider);

    if (!hasLinkedProvider) {
      setError('A linked Microsoft, Apple, or Google sign-in method is required for federated verification.');
      return;
    }

    setVerificationInProgress(true);
    setError(null);

    try {
      const currentRoute = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      const redirectUri = `${window.location.origin}${currentRoute}`;
      const result = await authService.startSelfServiceVerification(provider, {
        accessToken: accessToken || undefined,
        redirectUri,
      });

      sessionStorage.setItem(SELF_SERVICE_VERIFICATION_REDIRECT_PENDING_STORAGE_KEY, 'true');

      if (provider === 'google') {
        sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_REDIRECT_PENDING_STORAGE_KEY);
        setPendingGoogleVerificationChallenge(result.challengeToken);
        return;
      }

      if (provider === 'msentra') {
        sessionStorage.setItem(SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY, result.challengeToken);
        sessionStorage.setItem(SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY, currentRoute);
        await ensureMsalInitialized();
        await msalClient.loginRedirect({
          scopes: config.scopes,
          authority: resolveMicrosoftAuthority(capabilities?.methods.microsoft.authority),
          prompt: 'login',
        });
        return;
      }

      if (!result.authorizationUrl) {
        throw new Error(`Missing ${formatFederatedProviderLabel(provider)} verification URL.`);
      }

      sessionStorage.setItem(SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY, currentRoute);
      window.location.assign(result.authorizationUrl);
    } catch (verificationError) {
      clearPendingFederatedVerificationAttempt();
      logger.error('Failed to start federated verification:', verificationError);
      setError(verificationError instanceof Error ? verificationError.message : 'Failed to start federated verification.');
    } finally {
      setVerificationInProgress(false);
    }
  }, [accessToken, authService, capabilities, currentUser, userService]);

  const createGoogleVerificationChallenge = useCallback((): Promise<GoogleAuthChallengeResponse> => {
    if (!pendingGoogleVerificationChallenge) throw new Error('Google verification authorization is missing.');
    return authService.createGoogleChallenge('self_service_verification', {
      authorizationToken: pendingGoogleVerificationChallenge,
      accessToken: accessToken || undefined,
    });
  }, [accessToken, authService, pendingGoogleVerificationChallenge]);

  const completeGoogleVerification = useCallback(async (credential: string, challenge: GoogleAuthChallengeResponse) => {
    if (!pendingGoogleVerificationChallenge) throw new Error('Google verification authorization is missing.');
    const result = await authService.completeGoogle({
      purpose: 'self_service_verification',
      challengeToken: challenge.challengeToken,
      nonce: challenge.nonce,
      credential,
      authorizationToken: pendingGoogleVerificationChallenge,
      accessToken: accessToken || undefined,
    }) as CompleteSelfServiceVerificationResponse;
    setVerificationToken(result.verificationToken);
    setVerificationProvider('google');
    setVerificationProviderUserId(result.providerUserId);
    setVerificationExpiresAt(result.expiresAt);
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY, result.verificationToken);
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY, 'google');
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY, result.providerUserId);
    sessionStorage.setItem(SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY, result.expiresAt);
    setPendingGoogleVerificationChallenge(null);
    setVerificationInProgress(false);
  }, [accessToken, authService, pendingGoogleVerificationChallenge]);

  const handleGoogleVerificationError = useCallback((verificationError: unknown) => {
    logger.error('Failed to complete Google verification:', verificationError);
    setPendingGoogleVerificationChallenge(null);
    setVerificationInProgress(false);
    setError(verificationError instanceof Error ? verificationError.message : 'Failed to verify with Google.');
  }, []);

  const handleRequestDeletion = async () => {
    setLoading(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const response = await userService.requestAccountDeletion(
        {
          confirmationText,
          currentPassword: currentPassword || undefined,
          verificationToken: hasValidFederatedVerification ? verificationToken || undefined : undefined,
          passkeyVerificationToken: hasValidDeletionPasskeyVerification ? passkeyVerificationToken || undefined : undefined,
          totpVerificationToken: hasValidDeletionTotpVerification ? totpVerificationToken || undefined : undefined,
        },
        accessToken || undefined,
      );

      const deletionSuccessMessage = `Account deletion scheduled for ${new Date(response.scheduledFor).toLocaleString()}. Sign-out completed. Check your email for the recovery link.`;
      setSuccessMessage(deletionSuccessMessage);
      sessionStorage.setItem(POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY, deletionSuccessMessage);
      setShowDeleteConfirm(false);
      await logout();
    } catch (requestError) {
      logger.error('Failed to request account deletion:', requestError);
      setError(requestError instanceof Error ? requestError.message : 'Failed to request account deletion.');
    } finally {
      setLoading(false);
    }
  };

  const handlePasskeyVerification = useCallback(async (action: 'account_deletion' | 'duplicate_resolution') => {
    const resolvedUser = currentUser ?? await userService.getMe(accessToken || undefined);
    if (resolvedUser && resolvedUser !== currentUser) {
      setCurrentUser(resolvedUser);
    }

    if (!resolvedUser) {
      setError('You must be signed in to verify with a passkey.');
      return;
    }

    setPasskeyVerificationInProgress(true);
    setError(null);

    try {
      if (!isPasskeySupported()) {
        throw new Error('This browser does not support passkeys.');
      }

      const completion = await completePasskeyStepUpFlow(authService, action, {
        accessToken: accessToken || undefined,
        verifyWithPasskeyImpl: verifyWithPasskey,
      });

      setPasskeyVerificationToken(completion.verificationToken);
      setPasskeyVerificationExpiresAt(completion.expiresAt);
      setPasskeyVerificationAction(action);
    } catch (verificationError) {
      logger.error('Failed to complete passkey verification:', verificationError);
      setError(verificationError instanceof Error ? verificationError.message : 'Failed to complete passkey verification.');
    } finally {
      setPasskeyVerificationInProgress(false);
    }
  }, [accessToken, authService, currentUser, userService]);

  const handleStartTotpVerification = useCallback(async (action: TotpVerificationAction) => {
    const resolvedUser = currentUser ?? await userService.getMe(accessToken || undefined);
    if (resolvedUser && resolvedUser !== currentUser) {
      setCurrentUser(resolvedUser);
    }

    if (!resolvedUser) {
      setError('You must be signed in to verify with an authenticator app.');
      return;
    }

    setTotpVerificationInProgress(true);
    setTotpError(null);
    setError(null);

    try {
      const challenge = await authService.startTotpStepUp(action, accessToken || undefined);
      setTotpChallenge(challenge);
      setTotpCode('');
      setTotpMethod(null);
      setShowTotpModal(true);
    } catch (verificationError) {
      logger.error('Failed to start authenticator app verification:', verificationError);
      setError(verificationError instanceof Error ? verificationError.message : 'Failed to start authenticator app verification.');
    } finally {
      setTotpVerificationInProgress(false);
    }
  }, [accessToken, authService, currentUser, userService]);

  const handleCompleteTotpVerification = useCallback(async () => {
    if (!totpChallenge || !totpCode.trim()) {
      setTotpError('Enter the code from your authenticator app or one of your backup codes.');
      return;
    }

    setTotpVerificationInProgress(true);
    setTotpError(null);

    try {
      const completion = await authService.completeTotpStepUp(
        totpChallenge.action,
        totpChallenge.challengeToken,
        totpCode.trim(),
        accessToken || undefined,
      );

      setTotpVerificationToken(completion.verificationToken);
      setTotpVerificationExpiresAt(completion.expiresAt);
      setTotpVerificationAction(completion.action);
      setTotpMethod(completion.method);
      setShowTotpModal(false);
      setTotpChallenge(null);
      setTotpCode('');
    } catch (verificationError) {
      logger.error('Failed to complete authenticator app verification:', verificationError);
      setTotpError(verificationError instanceof Error ? verificationError.message : 'Failed to complete authenticator app verification.');
    } finally {
      setTotpVerificationInProgress(false);
    }
  }, [accessToken, authService, totpChallenge, totpCode]);

  return (
    <div className={`account-settings-root ${theme}`}>
      <div className="account-settings-header">
        <div>
          <h2 className="settings-panel-title">Account</h2>
        </div>
        <p className="account-settings-copy mb-0">
          Schedule deletion of this account with time to recover it, or permanently remove an unwanted duplicate.
        </p>
      </div>

      {successMessage && <Alert variant="success">{successMessage}</Alert>}
      {error && <Alert variant="danger">{error}</Alert>}

      <div className="account-settings-grid">
        <section className="settings-card account-option-card account-option-card--recoverable">
          <div className="account-option-card__header">
            <div>
              <h5 className="account-option-card__title">Schedule Account Deletion</h5>
            </div>
            <span className="account-option-card__badge">Grace Window</span>
          </div>
          <p className="account-option-card__copy">
            This signs you out immediately and starts a recovery window. Your sign-in methods stay reserved until the deletion window expires.
          </p>
          <ul className="account-option-card__list">
          <li>Your account is locked immediately.</li>
          <li>You can recover it from the email link during the recovery window.</li>
          <li>After the window ends, your data and identities are permanently deleted.</li>
          </ul>
          <div className="account-option-card__actions">
            <Button variant="outline-danger" onClick={() => setShowDeleteConfirm(true)}>
              Schedule Account Deletion
            </Button>
          </div>
          {hasPasskey && (
            <div className="mt-3">
              <div className="account-option-card__eyebrow">Passkey Step-Up</div>
              <p className="account-option-card__copy mb-2">
                Use a passkey as a short-lived approval token for this destructive action.
              </p>
              <Button
                variant={hasValidDeletionPasskeyVerification ? 'success' : 'outline-primary'}
                onClick={() => void handlePasskeyVerification('account_deletion')}
                disabled={passkeyVerificationInProgress}
              >
                {passkeyVerificationInProgress ? <Spinner animation="border" size="sm" /> : hasValidDeletionPasskeyVerification ? 'Verified with passkey' : 'Verify with passkey'}
              </Button>
            </div>
          )}
          {hasTotp && (
            <div className="mt-3">
              <div className="account-option-card__eyebrow">Authenticator App Step-Up</div>
              <p className="account-option-card__copy mb-2">
                Use your authenticator app or a recovery code as a short-lived approval token for this destructive action.
              </p>
              <Button
                variant={hasValidDeletionTotpVerification ? 'success' : 'outline-primary'}
                onClick={() => void handleStartTotpVerification('account_deletion')}
                disabled={totpVerificationInProgress}
              >
                {totpVerificationInProgress ? <Spinner animation="border" size="sm" /> : hasValidDeletionTotpVerification ? 'Verified with authenticator app' : 'Verify with authenticator app'}
              </Button>
            </div>
          )}
          {!hasEmailIdentity && federatedVerificationProvider && (
            <div className="mt-3">
              <div className="account-option-card__eyebrow">Federated Step-Up</div>
              <p className="account-option-card__copy mb-2">
                Fresh verification from one of your linked Microsoft, Apple, or Google sign-in methods is required before scheduling deletion for federated-only accounts.
              </p>
              <div className="d-flex flex-wrap gap-2">
                {federatedVerificationProviders.map((provider) => {
                  const providerLabel = formatFederatedProviderLabel(provider);
                  const isProviderVerified = hasValidFederatedVerification && verificationProvider === provider;

                  return provider === 'google'
                    && pendingGoogleVerificationChallenge
                    && capabilities?.methods.google.clientId ? (
                    <GoogleIdentityButton
                      key={provider}
                      clientId={capabilities.methods.google.clientId}
                      challengeScope="self-service-verification"
                      createChallenge={createGoogleVerificationChallenge}
                      complete={completeGoogleVerification}
                      theme={theme}
                      onError={handleGoogleVerificationError}
                    />
                  ) : (
                    <Button
                      key={provider}
                      variant={isProviderVerified ? 'success' : 'outline-primary'}
                      onClick={() => void handleStartFederatedVerification(provider)}
                      disabled={verificationInProgress}
                    >
                      {verificationInProgress
                        ? <Spinner animation="border" size="sm" />
                        : isProviderVerified
                          ? `Verified with ${providerLabel}`
                          : `Verify with ${providerLabel}`}
                    </Button>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        <section className="settings-card account-option-card account-option-card--duplicate">
          <DuplicateAccountResolution
            hasEmailIdentity={hasEmailIdentity}
            hasPasskey={hasPasskey}
            hasTotp={hasTotp}
            federatedVerificationProvider={federatedVerificationProvider}
            verificationToken={verificationToken || undefined}
            verificationExpiresAt={verificationExpiresAt || undefined}
            passkeyVerificationToken={hasValidDuplicatePasskeyVerification ? passkeyVerificationToken || undefined : undefined}
            passkeyVerificationExpiresAt={duplicatePasskeyVerificationExpiresAt || undefined}
            totpVerificationToken={hasValidDuplicateTotpVerification ? totpVerificationToken || undefined : undefined}
            totpVerificationExpiresAt={duplicateTotpVerificationExpiresAt || undefined}
            verificationInProgress={verificationInProgress}
            passkeyVerificationInProgress={passkeyVerificationInProgress}
            totpVerificationInProgress={totpVerificationInProgress}
            onRequestFederatedVerification={federatedVerificationProvider ? () => handleStartFederatedVerification(federatedVerificationProvider) : undefined}
            onRequestPasskeyVerification={() => handlePasskeyVerification('duplicate_resolution')}
            onRequestTotpVerification={() => handleStartTotpVerification('duplicate_resolution')}
          />
        </section>
      </div>

      <Modal aria-labelledby="accountsettings-confirm-account-deletion" show={showDeleteConfirm} onHide={() => setShowDeleteConfirm(false)} centered className={`settings-nested-modal ${theme}`}>
        <Modal.Header closeButton>
          <Modal.Title id="accountsettings-confirm-account-deletion">Confirm Account Deletion</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Alert variant="warning">
            This is the normal recoverable deletion flow for your main GAIA account. You will be signed out immediately, and your account will enter a recovery window before final purge.
          </Alert>
          <Form.Group className="mb-3" controlId="accountDeletionConfirmationText">
            <Form.Label>Type <strong>{DELETE_CONFIRMATION_TEXT}</strong> to continue</Form.Label>
            <Form.Control value={confirmationText} onChange={(event) => setConfirmationText(event.target.value)} />
          </Form.Group>
          {hasEmailIdentity && (
            <Form.Group className="mb-3" controlId="accountDeletionCurrentPassword">
              <Form.Label>Current password</Form.Label>
              <Form.Control type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
              <Form.Text muted>
                Required for accounts that use email/password sign-in.
              </Form.Text>
            </Form.Group>
          )}
          {hasPasskey && (
            <Form.Group className="mb-3" controlId="accountDeletionPasskeyVerification">
              <Form.Label>Fresh passkey verification</Form.Label>
              <div className="d-flex flex-column gap-2">
                <Button
                  variant={hasValidDeletionPasskeyVerification ? 'success' : 'outline-primary'}
                  onClick={() => void handlePasskeyVerification('account_deletion')}
                  disabled={passkeyVerificationInProgress || loading}
                >
                  {passkeyVerificationInProgress ? <Spinner animation="border" size="sm" /> : hasValidDeletionPasskeyVerification ? 'Verified with passkey' : 'Verify with passkey'}
                </Button>
                <Form.Text muted>
                  Passkey verification can be used instead of your current password or federated step-up.
                  {deletionPasskeyVerificationExpiresAt ? ` Current verification expires at ${new Date(deletionPasskeyVerificationExpiresAt).toLocaleTimeString()}.` : ''}
                </Form.Text>
              </div>
            </Form.Group>
          )}
          {hasTotp && (
            <Form.Group className="mb-3" controlId="accountDeletionTotpVerification">
              <Form.Label>Fresh authenticator app verification</Form.Label>
              <div className="d-flex flex-column gap-2">
                <Button
                  variant={hasValidDeletionTotpVerification ? 'success' : 'outline-primary'}
                  onClick={() => void handleStartTotpVerification('account_deletion')}
                  disabled={totpVerificationInProgress || loading}
                >
                  {totpVerificationInProgress ? <Spinner animation="border" size="sm" /> : hasValidDeletionTotpVerification ? `Verified with ${totpMethod === 'backup_code' ? 'backup code' : 'authenticator app'}` : 'Verify with authenticator app'}
                </Button>
                <Form.Text muted>
                  Authenticator app or backup-code verification can be used instead of your current password or federated step-up.
                  {deletionTotpVerificationExpiresAt ? ` Current verification expires at ${new Date(deletionTotpVerificationExpiresAt).toLocaleTimeString()}.` : ''}
                </Form.Text>
              </div>
            </Form.Group>
          )}
          {!hasEmailIdentity && federatedVerificationProvider && (
            <Form.Group className="mb-3" controlId="accountDeletionFederatedVerification">
              <Form.Label>Fresh federated verification</Form.Label>
              <div className="d-flex flex-column gap-2">
                <div className="d-flex flex-wrap gap-2">
                  {federatedVerificationProviders.map((provider) => {
                    const providerLabel = formatFederatedProviderLabel(provider);
                    const isProviderVerified = hasValidFederatedVerification && verificationProvider === provider;

                    return (
                      <Button
                        key={provider}
                        variant={isProviderVerified ? 'success' : 'outline-primary'}
                        onClick={() => void handleStartFederatedVerification(provider)}
                        disabled={verificationInProgress || loading}
                      >
                        {verificationInProgress
                          ? <Spinner animation="border" size="sm" />
                          : isProviderVerified
                            ? `Verified with ${providerLabel}`
                            : `Verify with ${providerLabel}`}
                      </Button>
                    );
                  })}
                </div>
                <Form.Text muted>
                  Required for federated-only accounts before scheduling deletion. Any currently linked Microsoft or Apple sign-in method can approve this action.
                  {verificationExpiresAt ? ` Current verification expires at ${new Date(verificationExpiresAt).toLocaleTimeString()}.` : ''}
                </Form.Text>
              </div>
            </Form.Group>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setShowDeleteConfirm(false)} disabled={loading}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={handleRequestDeletion}
            disabled={loading || confirmationText !== DELETE_CONFIRMATION_TEXT || (!hasValidDeletionPasskeyVerification && !hasValidDeletionTotpVerification && !hasEmailIdentity && Boolean(federatedVerificationProvider) && !hasValidFederatedVerification)}
          >
            {loading ? <Spinner animation="border" size="sm" /> : 'Schedule Deletion'}
          </Button>
        </Modal.Footer>
      </Modal>

      <Modal aria-labelledby="accountsettings-authenticator-app-verification" show={showTotpModal} onHide={() => !totpVerificationInProgress && setShowTotpModal(false)} centered className={`settings-nested-modal ${theme}`}>
        <Modal.Header closeButton={!totpVerificationInProgress}>
          <Modal.Title id="accountsettings-authenticator-app-verification">Authenticator App Verification</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p>
            Enter the current code from your authenticator app to approve this action.
            {totpChallenge?.backupCodesRemaining ? ` Backup codes are also accepted. Remaining codes: ${totpChallenge.backupCodesRemaining}.` : ''}
          </p>
          {totpError ? <Alert variant="danger">{totpError}</Alert> : null}
          <Form.Group controlId="totpStepUpCode">
            <Form.Label>Code</Form.Label>
            <Form.Control
              value={totpCode}
              onChange={(event) => setTotpCode(event.target.value)}
              placeholder="123456 or ABCD-EFGH"
              disabled={totpVerificationInProgress}
            />
          </Form.Group>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setShowTotpModal(false)} disabled={totpVerificationInProgress}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void handleCompleteTotpVerification()} disabled={totpVerificationInProgress}>
            {totpVerificationInProgress ? <Spinner animation="border" size="sm" /> : 'Verify'}
          </Button>
        </Modal.Footer>
      </Modal>
    </div>
  );
};

export default AccountSettings;
