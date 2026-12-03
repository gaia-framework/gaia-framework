import AdminAuthBrand from '../../components/AdminAuthBrand';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { config } from "../../config/config";
import { Alert, Button } from 'react-bootstrap';
import './LoginPage.css';
import { toast } from 'react-toastify';
import type { SetLoading } from '../../types';
import { AuthService } from '../../services/AuthService';
import { ApiClientError } from '../../services/AuthService';
import { getPasskeyLoginErrorMessage, persistPostLoginRedirect } from '../../services/AuthService';
import type { AuthLoginResponse, BrowserSessionResponse, TotpLoginChallengeResponse } from '../../services/AuthService';
import { UserService } from '../../services/UserService';
import { isPasskeySupported, verifyWithPasskey } from '../../lib/auth/passkeys';
import { ensureMsalInitialized, msalClient, presentMicrosoftAuthenticationError, resolveMicrosoftAuthority } from '../../lib/auth/msalClient';
import ForgotPasswordModal from '../../components/Modals/ForgotPasswordModal';
import LoginModal from '../../components/Modals/LoginModal';
import LoginTotpChallengeModal from '../../components/Modals/LoginTotpChallengeModal';
import { useAuth } from '../../hooks/useAuth';
import { useTheme } from '../../hooks/useTheme';
import { isAdminRole } from '../../utils/authUtils';
import logger from '../../utils/logger';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { PENDING_DELETION_RECOVERY_EMAIL_STORAGE_KEY, PENDING_DELETION_RECOVERY_HINT_STORAGE_KEY } from '../../constants/accountRecovery';
import {
  ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY,
  getMicrosoftLoginPrompt,
} from '../../utils/credentialReauthentication';
import { GoogleIdentityButton } from '@gaia-framework/auth-ui';
import type { AuthCapabilities, GoogleAuthChallengeResponse } from '../../services/AuthService';
import FingerprintOutlinedIcon from '@mui/icons-material/FingerprintOutlined';
import EmailOutlinedIcon from '@mui/icons-material/EmailOutlined';

const TOTP_CHALLENGE_STORAGE_KEY = 'gaia.admin.auth.totp.challenge';
const MSENTRA_LINK_TOKEN_STORAGE_KEY = 'gaia.identity_link.msentra';
const MICROSOFT_LOGO_SRC = `${import.meta.env.BASE_URL}microsoft_logo.svg`;
const APPLE_LOGO_SRC = `${import.meta.env.BASE_URL}apple-logo.svg`;

type PendingTotpChallenge = TotpLoginChallengeResponse;

const isChallengeExpired = (expiresAt?: string) => {
  if (!expiresAt) {
    return true;
  }

  const expiresAtMs = new Date(expiresAt).getTime();
  return Number.isNaN(expiresAtMs) || expiresAtMs <= Date.now();
};

const isLocalhostUrl = (value?: string) => {
  if (!value) {
    return false;
  }

  try {
    const parsed = new URL(value);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
};

const LoginPage: React.FC = () => {
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const { setRole, setAuthProvider, setAccessToken, setUseCookies, setLoggedIn, setCurrentUser, login } = useAuth();
  const [pendingTotpChallenge, setPendingTotpChallenge] = useState<PendingTotpChallenge | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [totpLoading, setTotpLoading] = useState(false);
  const [totpError, setTotpError] = useState<string | null>(null);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [pendingDeletionHint, setPendingDeletionHint] = useState<string | null>(null);
  const [pendingDeletionEmail, setPendingDeletionEmail] = useState('');
  const [capabilities, setCapabilities] = useState<AuthCapabilities | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);

  const authService = useMemo(() => new AuthService(), []);
  const userService = useMemo(() => new UserService(), []);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { theme } = useTheme();
  const linkToken = searchParams.get('linkToken');
  const redirect = searchParams.get('redirect');
  const isMsEntraLinkFlow = !!linkToken || !!sessionStorage.getItem(MSENTRA_LINK_TOKEN_STORAGE_KEY);

  useEffect(() => {
    let cancelled = false;
    void authService.getCapabilities()
      .then(value => {
        if (!cancelled) setCapabilities(value);
      })
      .catch(error => {
        logger.error('Failed to load authentication capabilities:', error);
        if (!cancelled) setCapabilitiesError('Sign-in methods are temporarily unavailable.');
      });
    return () => { cancelled = true; };
  }, [authService]);

  useEffect(() => {
    if (linkToken) {
      sessionStorage.setItem(MSENTRA_LINK_TOKEN_STORAGE_KEY, linkToken);
    }
  }, [linkToken]);

  const clearStoredBearerAuth = useCallback(() => {
    sessionStorage.removeItem(TOTP_CHALLENGE_STORAGE_KEY);
    setAccessToken('');
    setUseCookies(false);
    setLoggedIn(false);
    setRole('');
    setAuthProvider(null);
    setCurrentUser(null);
  }, [setAccessToken, setUseCookies, setLoggedIn, setRole, setAuthProvider, setCurrentUser]);

  useEffect(() => {
    const storedHint = sessionStorage.getItem(PENDING_DELETION_RECOVERY_HINT_STORAGE_KEY);
    const storedEmail = sessionStorage.getItem(PENDING_DELETION_RECOVERY_EMAIL_STORAGE_KEY);
    const storedTotpChallenge = sessionStorage.getItem(TOTP_CHALLENGE_STORAGE_KEY);

    if (storedHint) {
      setPendingDeletionHint(storedHint);
      sessionStorage.removeItem(PENDING_DELETION_RECOVERY_HINT_STORAGE_KEY);
    }

    if (storedEmail) {
      setPendingDeletionEmail(storedEmail);
      sessionStorage.removeItem(PENDING_DELETION_RECOVERY_EMAIL_STORAGE_KEY);
    }

    if (storedTotpChallenge) {
      try {
        const parsedChallenge = JSON.parse(storedTotpChallenge) as PendingTotpChallenge;
        if (isChallengeExpired(parsedChallenge.expiresAt)) {
          sessionStorage.removeItem(TOTP_CHALLENGE_STORAGE_KEY);
          clearStoredBearerAuth();
          toast.info('Authenticator app verification expired. Start sign-in again.');
          return;
        }

        setPendingTotpChallenge(parsedChallenge);
        clearStoredBearerAuth();
      } catch {
        sessionStorage.removeItem(TOTP_CHALLENGE_STORAGE_KEY);
      }
    }
  }, [clearStoredBearerAuth]);

  const clearPendingTotpChallenge = () => {
    sessionStorage.removeItem(TOTP_CHALLENGE_STORAGE_KEY);
    setPendingTotpChallenge(null);
    setTotpCode('');
    setTotpError(null);
    setTotpLoading(false);
  };

  const cancelPendingTotpChallenge = async () => {
    clearStoredBearerAuth();
    clearPendingTotpChallenge();

    try {
      await authService.logout();
    } catch (error) {
      logger.info('Ignoring logout failure while cancelling pending authenticator verification.', error);
    }
  };

  const finalizeSessionLogin = async (_response: BrowserSessionResponse, provider: 'credentials' | 'msal' | 'apple' | 'google') => {
    const user = await userService.getMe();
    if (!user) throw new Error('Authenticated user could not be loaded.');
    if (!isAdminRole(user.role)) {
      try {
        await authService.logout();
      } catch (error) {
        logger.info('Ignoring logout failure while rejecting a non-administrator session.', error);
      }
      clearStoredBearerAuth();
      throw new Error('Access denied: admins and owners only.');
    }

    setRole(user.role ?? '');
    setCurrentUser(user);
    setAuthProvider(provider);
    setAccessToken('');
    setUseCookies(true);
    setLoggedIn(true);
    setShowLoginModal(false);
    setPendingTotpChallenge(null);
    setTotpCode('');
    setTotpError(null);
    sessionStorage.removeItem(TOTP_CHALLENGE_STORAGE_KEY);

    await login(redirect);
  };

  const handleAuthLoginResponse = async (response: AuthLoginResponse, provider: 'credentials' | 'msal' | 'apple' | 'google') => {
    if ('requiresTotp' in response && response.requiresTotp) {
      clearStoredBearerAuth();
      sessionStorage.setItem(TOTP_CHALLENGE_STORAGE_KEY, JSON.stringify(response));
      setPendingTotpChallenge(response);
      setTotpCode('');
      setTotpError(null);
      setShowLoginModal(false);
      return;
    }

    await finalizeSessionLogin(response as BrowserSessionResponse, provider);
  };

  const createGoogleLoginChallenge = useCallback(
    (): Promise<GoogleAuthChallengeResponse> => authService.createGoogleChallenge('login'),
    [authService],
  );

  const completeGoogleLogin = useCallback(async (credential: string, challenge: GoogleAuthChallengeResponse) => {
    persistPostLoginRedirect(ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY, searchParams.get('redirect'));
    const response = await authService.completeGoogle({
      purpose: 'login',
      challengeToken: challenge.challengeToken,
      nonce: challenge.nonce,
      credential,
    });
    await handleAuthLoginResponse(response as AuthLoginResponse, 'google');
  }, [authService, searchParams]);

  const handleGoogleError = useCallback((error: unknown) => {
    logger.error('Google sign-in failed:', error);
    toast.error(error instanceof Error ? error.message : 'Failed to sign in with Google.');
  }, []);

  useEffect(() => {
    const totpStatus = searchParams.get('totpStatus');
    const challengeToken = searchParams.get('totpChallengeToken');
    const expiresAt = searchParams.get('totpChallengeExpiresAt');
    const primaryAuthMethod = searchParams.get('totpPrimaryAuthMethod');

    if (totpStatus !== 'required' || !challengeToken || !expiresAt || (primaryAuthMethod !== 'password' && primaryAuthMethod !== 'federated')) {
      return;
    }

    const challenge: PendingTotpChallenge = {
      requiresTotp: true,
      challengeToken,
      expiresAt,
      primaryAuthMethod,
    };

    sessionStorage.setItem(TOTP_CHALLENGE_STORAGE_KEY, JSON.stringify(challenge));
    setPendingTotpChallenge(challenge);
    setShowLoginModal(false);
    setTotpCode('');
    setTotpError(null);
    navigate('/login', { replace: true });
  }, [navigate, searchParams]);

  const handleMsalLogin = async () => {
    try {
      clearPendingTotpChallenge();
      persistPostLoginRedirect(ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY, searchParams.get('redirect'));
      if (linkToken) {
        sessionStorage.setItem(MSENTRA_LINK_TOKEN_STORAGE_KEY, linkToken);
      }
      await ensureMsalInitialized();
      await msalClient.loginRedirect({
        scopes: config.scopes,
        authority: resolveMicrosoftAuthority(capabilities?.methods.microsoft.authority),
        prompt: getMicrosoftLoginPrompt(searchParams),
      });
    } catch (error) {
      const failure = presentMicrosoftAuthenticationError(error);
      logger.error('Microsoft login could not be started.', { category: failure.code });
      toast.error(failure.message);
    }
  };

  const handleTraditionalLogin = async (identifier: string, password: string, setLoading: SetLoading) => {
    if (identifier && password) {
      try {
        clearPendingTotpChallenge();
        persistPostLoginRedirect(ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY, searchParams.get('redirect'));
        setPendingDeletionHint(null);
        const response = await authService.loginWithCredentials(identifier, password);
        await handleAuthLoginResponse(response, 'credentials');
      } catch (error) {
        logger.error('Error during local authentication:', error);
        if (error instanceof ApiClientError && error.code === 'account_pending_deletion') {
          const normalizedEmail = identifier.includes('@') ? identifier.trim().toLowerCase() : '';
          setPendingDeletionHint(error.message);
          setPendingDeletionEmail(normalizedEmail);
          toast.error(error.message);
        } else {
          toast.error(error instanceof Error ? error.message : `Error during local authentication: ${error}`);
        }
      } finally {
        setLoading(false);
      }
    } else {
      logger.error('Username or password not provided');
      toast.error('Username or password not provided');
    }
  };

  const handlePasskeyLogin = async () => {
    try {
      if (!isPasskeySupported()) {
        throw new Error('This browser does not support passkeys.');
      }

      clearPendingTotpChallenge();
      persistPostLoginRedirect(ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY, searchParams.get('redirect'));
      setPasskeyLoading(true);
      setPendingDeletionHint(null);
      const start = await authService.startPasskeyLogin();
      const responsePayload = await verifyWithPasskey(start.options);
      const response = await authService.completePasskeyLogin(start.challengeToken, responsePayload as unknown as Record<string, unknown>);
      await handleAuthLoginResponse(response, 'credentials');
    } catch (error) {
      logger.error('Error during passkey authentication:', error);
      if (error instanceof ApiClientError && error.code === 'account_pending_deletion') {
        setPendingDeletionHint(error.message);
        toast.error(error.message);
      } else {
        toast.error(getPasskeyLoginErrorMessage(error));
      }
    } finally {
      setPasskeyLoading(false);
    }
  };

  const handleAppleLogin = async () => {
    try {
      clearPendingTotpChallenge();
      persistPostLoginRedirect(ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY, searchParams.get('redirect'));
      const redirectUri = !isLocalhostUrl(config.applePostLoginRedirectUri)
        ? config.applePostLoginRedirectUri
        : `${window.location.origin}${window.location.pathname}${window.location.search}${window.location.hash}`;
      window.location.href = `${config.apiBaseUrl}${config.apiBasePath}/auth/apple/authorize?redirect_uri=${encodeURIComponent(redirectUri)}&client_id=gaia-admin-web`;
    } catch (error) {
      logger.error("Apple login failed:", error);
      toast.error("Failed to log in with Apple.");
    } finally {
      setAuthProvider('apple');
    }
  };

  const handleCompleteTotpLogin = async () => {
    if (!pendingTotpChallenge || !totpCode.trim()) {
      setTotpError('Enter the code from your authenticator app or one of your backup codes.');
      return;
    }

    try {
      setTotpLoading(true);
      setTotpError(null);
      const response = await authService.completeTotpLogin(pendingTotpChallenge.challengeToken, totpCode.trim());
      await finalizeSessionLogin(response, pendingTotpChallenge.primaryAuthMethod === 'federated' ? 'msal' : 'credentials');
    } catch (error) {
      logger.error('Error during authenticator app verification:', error);
      if (error instanceof ApiClientError) {
        if (/invalid or expired/i.test(error.message)) {
          setTotpError('Authenticator app verification expired. Cancel and start sign-in again.');
          return;
        }

        setTotpError(error.message);
        return;
      }
      setTotpError(error instanceof Error ? error.message : 'Failed to complete authenticator app verification.');
    } finally {
      setTotpLoading(false);
    }
  };

  const handleOpenRecovery = () => {
    const params = pendingDeletionEmail ? `?email=${encodeURIComponent(pendingDeletionEmail)}` : '';
    navigate(`/recover-account${params}`);
  };

  return (
    <main className={`admin-login-page admin-login-page--${theme}`}>
      <section className={`admin-login-card admin-login-card--${theme}`} aria-labelledby="admin-login-title">
        <AdminAuthBrand />
        <header className="admin-login-card__intro">
          <div className="admin-login-card__eyebrow">Administrator access</div>
          <h1 id="admin-login-title" className="admin-login-card__title">Sign in</h1>
          <p className="admin-login-card__lede">
            Choose a sign-in method linked to your administrator account.
          </p>
        </header>

        <div className="admin-login-actions">
          {pendingDeletionHint ? (
            <Alert variant="warning" className="w-100 admin-login-alert admin-login-alert--warning">
              <div>{pendingDeletionHint}</div>
              <Button variant="outline-warning" className="admin-login-alert__button" onClick={handleOpenRecovery}>
                Open Account Recovery
              </Button>
            </Alert>
          ) : null}

          {isMsEntraLinkFlow && (
            <Alert variant="info" className="w-100 admin-login-alert admin-login-alert--info">
              Complete Microsoft sign-in to link this account to your existing GAIA admin profile.
            </Alert>
          )}

          {capabilitiesError ? (
            <Alert variant="danger" className="w-100 admin-login-alert admin-login-alert--danger">
              {capabilitiesError}
            </Alert>
          ) : null}

          {capabilities?.methods.passkey.enabled && (
            <Button
              variant='light'
              onClick={() => void handlePasskeyLogin()}
              className="admin-login-button admin-login-button--primary"
              disabled={passkeyLoading}
            >
              <FingerprintOutlinedIcon aria-hidden="true" className="admin-login-button__icon" />
              <span>{passkeyLoading ? 'Signing In...' : 'Sign In with Passkey'}</span>
            </Button>
          )}

          {capabilities?.methods.email.enabled ? (
            <>
              <Button variant='light' onClick={() => setShowLoginModal(true)} className={`admin-login-button ${capabilities.methods.passkey.enabled ? 'admin-login-button--secondary' : 'admin-login-button--primary'}`}>
                <EmailOutlinedIcon aria-hidden="true" className="admin-login-button__icon" />
                <span>Sign In with Email</span>
              </Button>
              {capabilities.features.passwordRecovery.enabled ? (
                <div className="admin-login-links">
                  <button
                    className="admin-login-link"
                    type="button"
                    onClick={() => setShowForgotPassword(true)}
                  >
                    Forgot password?
                  </button>
                  <Link className="admin-login-link" to="/recover-account">
                    Recover account
                  </Link>
                </div>
              ) : null}
            </>
          ) : null}

          {(capabilities?.methods.email.enabled || capabilities?.methods.passkey.enabled)
            && (capabilities?.methods.microsoft.enabled || capabilities?.methods.apple.enabled || capabilities?.methods.google.enabled) && (
            <div className="admin-login-divider">
              <hr />
              <span>OR</span>
              <hr />
            </div>
          )}

          {capabilities?.methods.microsoft.enabled && (
            <Button variant='light' className="admin-login-button admin-login-button--provider" onClick={handleMsalLogin}>
              <img src={MICROSOFT_LOGO_SRC} alt="" /> <span>Continue with Microsoft</span>
            </Button>
          )}

          {capabilities?.methods.apple.enabled && (
            <Button variant='light' className="admin-login-button admin-login-button--provider" onClick={handleAppleLogin}>
              <img src={APPLE_LOGO_SRC} alt="" className="admin-login-button__apple-logo" /> <span>Continue with Apple</span>
            </Button>
          )}

          {capabilities?.methods.google.enabled && capabilities.methods.google.clientId && (
            <GoogleIdentityButton
              clientId={capabilities.methods.google.clientId}
              challengeScope="login"
              createChallenge={createGoogleLoginChallenge}
              complete={completeGoogleLogin}
              theme={theme}
              appearance="admin"
              onError={handleGoogleError}
            />
          )}
        </div>

        <footer className="admin-login-card__footer">© {new Date().getFullYear()} GAIA Framework</footer>
      </section>

      <LoginModal
        show={showLoginModal}
        handleClose={() => setShowLoginModal(false)}
        handleLogin={handleTraditionalLogin}
      />

      {showForgotPassword ? (
        <ForgotPasswordModal
          show={showForgotPassword}
          handleClose={() => setShowForgotPassword(false)}
        />
      ) : null}

      <LoginTotpChallengeModal
        show={!!pendingTotpChallenge}
        backupCodesRemaining={pendingTotpChallenge?.backupCodesRemaining}
        code={totpCode}
        loading={totpLoading}
        error={totpError}
        onCodeChange={setTotpCode}
        onSubmit={handleCompleteTotpLogin}
        onCancel={() => void cancelPendingTotpChallenge()}
      />
    </main>
  );
};

export default LoginPage;
