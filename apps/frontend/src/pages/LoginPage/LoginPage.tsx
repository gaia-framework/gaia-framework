import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { config } from "../../config/config";
import { Alert, Button } from 'react-bootstrap';
import LoginModal from '../../components/Modals/LoginModal';
import LoginTotpChallengeModal from '../../components/Modals/LoginTotpChallengeModal';
import './LoginPage.css';
import SignUpModal from '../../components/Modals/SignUpModal';
import { toast } from 'react-toastify';
import type { SetLoading } from '../../types';
import { AuthService } from '../../services/AuthService';
import { ApiClientError } from '../../services/AuthService';
import { getPasskeyLoginErrorMessage, persistPostLoginRedirect } from '../../services/AuthService';
import type { AuthLoginResponse, BrowserSessionResponse, TotpLoginChallengeResponse } from '../../services/AuthService';
import { UserService } from '../../services/UserService';
import { ensureMsalInitialized, msalClient, presentMicrosoftAuthenticationError, resolveMicrosoftAuthority } from '../../lib/auth/msalClient';
import { useAuth } from '../../hooks';
import logger from '../../utils/logger';
import ForgotPasswordModal from '../../components/Modals/ForgotPasswordModal';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { PENDING_DELETION_RECOVERY_EMAIL_STORAGE_KEY, PENDING_DELETION_RECOVERY_HINT_STORAGE_KEY } from '../../constants/accountRecovery';
import { isPasskeySupported, verifyWithPasskey } from '../../lib/auth/passkeys';
import { useTheme } from '../../hooks/useTheme';
import { FiKey, FiMail, FiMoon, FiSun, FiUserPlus } from 'react-icons/fi';
import { GoogleIdentityButton } from '@gaia-framework/auth-ui';
import type { AuthCapabilities, GoogleAuthChallengeResponse } from '../../services/AuthService';
import {
  TOTP_CHALLENGE_STORAGE_KEY,
  consumeGoogleRedirectError,
  persistGoogleRedirectReturn,
} from '../../utils/googleRedirectFlow';
import {
  MSENTRA_LINK_TOKEN_STORAGE_KEY,
  NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY,
  isValidNativeAccountAccessReturn,
} from '../AccountAccess/nativeAccountAccessReturn';

const POST_LOGIN_REDIRECT_STORAGE_KEY = 'gaia.post_login_redirect';
const EXTERNAL_CLAIM_TOKEN_STORAGE_KEY = 'gaia.external_identity_claim.token';
const EXTERNAL_CLAIM_PROVIDER_STORAGE_KEY = 'gaia.external_identity_claim.provider';
const MICROSOFT_LOGO_SRC = `${import.meta.env.BASE_URL}microsoft_logo.svg`;
const APPLE_LOGO_SRC = `${import.meta.env.BASE_URL}apple-logo.svg`;

type PendingTotpChallenge = TotpLoginChallengeResponse;
type RequestedLoginMethod = 'email' | 'msentra' | 'apple' | 'google';

const parseRequestedLoginMethod = (value: string | null): RequestedLoginMethod | null =>
  value === 'email' || value === 'msentra' || value === 'apple' || value === 'google' ? value : null;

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

const getLoginModalTitle = (
  nativeLoginMethod: RequestedLoginMethod | null,
  requiresFreshNativeLogin: boolean,
): string | undefined => {
  return nativeLoginMethod === 'email' || requiresFreshNativeLogin ? 'Sign in to GAIA' : undefined;
};

const getNativeProviderName = (method: RequestedLoginMethod | null): string =>
  method === 'msentra' ? 'Microsoft' : 'Apple';

const getLoginHeading = (requiresFreshNativeLogin: boolean): string =>
  requiresFreshNativeLogin ? 'Choose an account' : 'Welcome back';

const getLoginLede = (requiresFreshNativeLogin: boolean): string =>
  requiresFreshNativeLogin
    ? 'Sign in with the GAIA account you want to use with this app.'
    : 'Sign in to continue to GAIA.';

const completePendingExternalClaim = async (
  authService: AuthService,
) => {
  const claimToken = sessionStorage.getItem(EXTERNAL_CLAIM_TOKEN_STORAGE_KEY);
  const claimProvider = sessionStorage.getItem(EXTERNAL_CLAIM_PROVIDER_STORAGE_KEY) ?? 'external account';

  if (!claimToken) {
    return;
  }

  try {
    await authService.completeExternalIdentityClaim(claimToken);
    toast.success(`${claimProvider} linked successfully.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/invalid or expired external identity claim token/i.test(message)) {
      logger.info('Ignoring stale external identity claim token after successful sign-in.');
      return;
    }

    logger.error('Failed to complete external identity claim after credential login:', error);
    toast.error(
      error instanceof Error
        ? `Signed in successfully, but failed to link ${claimProvider}: ${error.message}`
        : `Signed in successfully, but failed to link ${claimProvider}.`
    );
  } finally {
    sessionStorage.removeItem(EXTERNAL_CLAIM_TOKEN_STORAGE_KEY);
    sessionStorage.removeItem(EXTERNAL_CLAIM_PROVIDER_STORAGE_KEY);
  }
};

const LoginPage: React.FC = () => {
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [showSignUpModal, setShowSignUpModal] = useState(false);
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const { theme, toggleTheme } = useTheme();
  const { setRole, setAuthProvider, setAccessToken, setUseCookies, setLoggedIn, setCurrentUser, login } = useAuth();
  const authService = useMemo(() => new AuthService(), []);
  const userService = useMemo(() => new UserService(), []);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [pendingDeletionHint, setPendingDeletionHint] = useState<string | null>(null);
  const [pendingDeletionEmail, setPendingDeletionEmail] = useState<string>('');
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  useEffect(() => {
    const restoreAfterBackNavigation = (event: PageTransitionEvent) => {
      if (event.persisted) setPasskeyLoading(false);
    };
    window.addEventListener('pageshow', restoreAfterBackNavigation);
    return () => window.removeEventListener('pageshow', restoreAfterBackNavigation);
  }, []);
  const [pendingTotpChallenge, setPendingTotpChallenge] = useState<PendingTotpChallenge | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [totpLoading, setTotpLoading] = useState(false);
  const [totpError, setTotpError] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<AuthCapabilities | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const requestedLoginMethodStarted = useRef(false);
  const linkToken = searchParams.get('linkToken');
  const nativeAccountAccessReturn = searchParams.get('return_uri');
  const requestedLoginMethod = parseRequestedLoginMethod(searchParams.get('login_method'));
  const requiresFreshNativeLogin = searchParams.get('native_oauth') === '1'
    && searchParams.get('prompt') === 'login';
  const useGoogleRedirect = searchParams.get('native_oauth') === '1';
  const nativeLoginMethod = useRef(
    searchParams.get('native_oauth') === '1' ? requestedLoginMethod : null,
  ).current;
  const isNativeProviderTransition = nativeLoginMethod === 'msentra' || nativeLoginMethod === 'apple';
  const loginModalTitle = getLoginModalTitle(nativeLoginMethod, requiresFreshNativeLogin);
  const alternateTheme = theme === 'dark' ? 'light' : 'dark';
  const externalClaimToken = sessionStorage.getItem(EXTERNAL_CLAIM_TOKEN_STORAGE_KEY);
  const externalClaimProvider = sessionStorage.getItem(EXTERNAL_CLAIM_PROVIDER_STORAGE_KEY);
  const isMsEntraLinkFlow = !!linkToken || !!sessionStorage.getItem(MSENTRA_LINK_TOKEN_STORAGE_KEY);
  const isExternalClaimFlow = !!externalClaimToken;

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
      if (nativeAccountAccessReturn && isValidNativeAccountAccessReturn(nativeAccountAccessReturn)) {
        sessionStorage.setItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY, nativeAccountAccessReturn);
      } else {
        sessionStorage.removeItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY);
      }
    }
  }, [linkToken, nativeAccountAccessReturn]);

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
        setPendingTotpChallenge(JSON.parse(storedTotpChallenge) as PendingTotpChallenge);
      } catch {
        sessionStorage.removeItem(TOTP_CHALLENGE_STORAGE_KEY);
      }
    }
  }, []);

  useEffect(() => {
    const googleRedirectError = consumeGoogleRedirectError();
    if (googleRedirectError) toast.error(googleRedirectError);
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
    navigate('/', { replace: true });
  }, [navigate, searchParams]);

  const handleMsalLogin = useCallback(async () => {
    try {
      persistPostLoginRedirect(POST_LOGIN_REDIRECT_STORAGE_KEY, searchParams.get('redirect'));

      if (linkToken) {
        sessionStorage.setItem(MSENTRA_LINK_TOKEN_STORAGE_KEY, linkToken);
        if (nativeAccountAccessReturn && isValidNativeAccountAccessReturn(nativeAccountAccessReturn)) {
          sessionStorage.setItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY, nativeAccountAccessReturn);
        } else {
          sessionStorage.removeItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY);
        }
      }

      await ensureMsalInitialized();

      await msalClient.loginRedirect({
        scopes: config.scopes,
        authority: resolveMicrosoftAuthority(capabilities?.methods.microsoft.authority),
        prompt: searchParams.get('reauth') === '1' ? 'login' : 'select_account',
      });
    } catch (error) {
      const failure = presentMicrosoftAuthenticationError(error);
      logger.error('Microsoft login could not be started.', { category: failure.code });
      toast.error(failure.message);
    }
  }, [capabilities, linkToken, nativeAccountAccessReturn, searchParams]);

  const handleTraditionalLogin = async (identifier: string, password: string, setLoading: SetLoading) => {
    if (identifier && password) {
      try {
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

      persistPostLoginRedirect(POST_LOGIN_REDIRECT_STORAGE_KEY, searchParams.get('redirect'));
      setPasskeyLoading(true);
      setPendingDeletionHint(null);

      const start = await authService.startPasskeyLogin();
      const responsePayload = await verifyWithPasskey(start.options);
      const response = await authService.completePasskeyLogin(start.challengeToken, responsePayload as unknown as Record<string, unknown>);
      await finalizeSessionLogin(response, 'credentials');
    } catch (error) {
      logger.error('Error during passkey authentication:', error);
      toast.error(getPasskeyLoginErrorMessage(error));
      setPasskeyLoading(false);
    }
  };

  const handleSignUp = async (email: string, password: string, setLoading: SetLoading) => {
    if (email && password) {
      try {
        await userService.registerUser(email, password);

        setShowSignUpModal(false);
        toast.success('User registered successfully');
      } catch (error) {
        logger.error('Error during user registration:', error);
        toast.error(`Error during user registration: ${error}`);
      } finally {
        setLoading(false);
      }
    } else {
      logger.error('Email or password not provided');
      toast.error('Email or password not provided');
    }
  };

  const handleAppleLogin = useCallback(async () => {
    try {
      persistPostLoginRedirect(POST_LOGIN_REDIRECT_STORAGE_KEY, searchParams.get('redirect'));

      // Utilizes server-side auth for Apple login
      const redirectUri = !isLocalhostUrl(config.applePostLoginRedirectUri)
        ? config.applePostLoginRedirectUri
        : `${window.location.origin}${window.location.pathname}${window.location.search}${window.location.hash}`;
      window.location.href = `${config.apiBaseUrl}${config.apiBasePath}/auth/apple/authorize?redirect_uri=${encodeURIComponent(redirectUri)}&client_id=gaia-web`;
    } catch (error) {
      logger.error("Apple login failed:", error);
      toast.error("Failed to log in with Apple.");
    } finally {
      setAuthProvider('apple');
    }
  }, [searchParams, setAuthProvider]);

  useEffect(() => {
    if (!requestedLoginMethod || requestedLoginMethodStarted.current || !capabilities) return;
    requestedLoginMethodStarted.current = true;

    const visibleUrl = new URL(window.location.href);
    visibleUrl.searchParams.delete('login_method');
    visibleUrl.searchParams.delete('native_oauth');
    window.history.replaceState(window.history.state, '', `${visibleUrl.pathname}${visibleUrl.search}${visibleUrl.hash}`);

    if (requestedLoginMethod === 'email' && capabilities.methods.email.enabled) {
      setShowLoginModal(true);
      return;
    }

    if (requestedLoginMethod === 'msentra' && capabilities.methods.microsoft.enabled) {
      void handleMsalLogin();
      return;
    }

    if (requestedLoginMethod === 'apple' && capabilities.methods.apple.enabled) {
      void handleAppleLogin();
    }
  }, [capabilities, requestedLoginMethod, handleAppleLogin, handleMsalLogin]);

  const handleOpenRecovery = () => {
    const params = pendingDeletionEmail ? `?email=${encodeURIComponent(pendingDeletionEmail)}` : '';
    navigate(`/recover-account${params}`);
  };

  const finalizeSessionLogin = async (_response: BrowserSessionResponse, provider: 'credentials' | 'msal' | 'apple' | 'google') => {
    const user = await userService.getMe();
    if (!user) throw new Error('Authenticated user could not be loaded.');

    await completePendingExternalClaim(authService);

    setRole(user.role);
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

    await login();
  };

  const handleAuthLoginResponse = async (response: AuthLoginResponse, provider: 'credentials' | 'msal' | 'apple' | 'google') => {
    if ('requiresTotp' in response && response.requiresTotp) {
      setPendingTotpChallenge(response);
      setTotpCode('');
      setTotpError(null);
      sessionStorage.setItem(TOTP_CHALLENGE_STORAGE_KEY, JSON.stringify(response));
      setShowLoginModal(false);
      return;
    }

    await finalizeSessionLogin(response as BrowserSessionResponse, provider);
  };

  const createGoogleLoginChallenge = useCallback(
    (): Promise<GoogleAuthChallengeResponse> => authService.createGoogleChallenge('login'),
    [authService],
  );

  const completeGoogleLogin = async (credential: string, challenge: GoogleAuthChallengeResponse) => {
    persistPostLoginRedirect(POST_LOGIN_REDIRECT_STORAGE_KEY, searchParams.get('redirect'));
    const response = await authService.completeGoogle({
      purpose: 'login',
      challengeToken: challenge.challengeToken,
      nonce: challenge.nonce,
      credential,
    });
    await handleAuthLoginResponse(response as AuthLoginResponse, 'google');
  };

  const handleGoogleError = useCallback((error: unknown) => {
    logger.error('Google sign-in failed:', error);
    toast.error(error instanceof Error ? error.message : 'Failed to sign in with Google.');
  }, []);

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
      setTotpError(error instanceof Error ? error.message : 'Failed to complete authenticator app verification.');
    } finally {
      setTotpLoading(false);
    }
  };

  const handleCancelTotpLogin = () => {
    sessionStorage.removeItem(TOTP_CHALLENGE_STORAGE_KEY);
    setPendingTotpChallenge(null);
    setTotpCode('');
    setTotpError(null);
  };

  if (isNativeProviderTransition) {
    const providerName = getNativeProviderName(requestedLoginMethod);
    return (
      <main className={`login-page login-page--${theme} native-oauth-transition`} aria-live="polite" aria-busy="true">
        <div className="native-oauth-transition__mark" aria-hidden="true" />
        <img className="native-oauth-transition__logo" src={`${import.meta.env.BASE_URL}gaia-mark.svg`} alt="" />
        <h1>GAIA</h1>
        <p>Opening {providerName} sign-in...</p>
      </main>
    );
  }

  return (
    <div className={`login-page login-page--${theme}`}>
      <header className="login-page__header">
        <div className="login-page__brand" aria-label="GAIA">
          <img src={`${import.meta.env.BASE_URL}gaia-mark.svg`} alt="" />
          <span>GAIA</span>
        </div>
        <button
          type="button"
          className="login-page__theme-toggle"
          onClick={() => toggleTheme(alternateTheme)}
          aria-label={`Switch to ${alternateTheme} mode`}
          title={`Switch to ${alternateTheme} mode`}
        >
          {theme === 'dark' ? <FiSun aria-hidden="true" /> : <FiMoon aria-hidden="true" />}
        </button>
      </header>

      <main className="login-page__main">
        {!capabilities && !capabilitiesError && (
          <output className="login-methods-status">Loading sign-in methods…</output>
        )}
        <section className="login-page__content" aria-labelledby="login-title" hidden={!capabilities && !capabilitiesError}>
          <div className="login-panel">
            <img className="login-panel__mark" src={`${import.meta.env.BASE_URL}gaia-mark.svg`} alt="" />
            <h1 id="login-title">{getLoginHeading(requiresFreshNativeLogin)}</h1>
            <p className="login-panel__lede">{getLoginLede(requiresFreshNativeLogin)}</p>

            <div className="login-actions gaia-themed-actions">
              {pendingDeletionHint && (
                <Alert variant="warning" className="login-alert login-alert--warning login-recovery-alert">
                  <div>{pendingDeletionHint}</div>
                  <Button variant="outline-warning" className="login-alert__action login-recovery-alert__button" onClick={handleOpenRecovery}>
                    Open Account Recovery
                  </Button>
                </Alert>
              )}

              {isMsEntraLinkFlow && (
                <Alert variant="info" className="login-alert login-alert--info">
                  Complete Microsoft sign-in to link this account to your existing GAIA profile.
                </Alert>
              )}

              {isExternalClaimFlow && (
                <Alert variant="info" className="login-alert login-alert--info">
                  Sign in to connect your {externalClaimProvider ?? 'external'} account to your GAIA profile.
                </Alert>
              )}

              {capabilitiesError && (
                <Alert variant="danger" className="login-alert login-alert--danger">
                  {capabilitiesError}
                </Alert>
              )}

              {capabilities?.methods.passkey.enabled && (
                <Button onClick={() => void handlePasskeyLogin()} className="login-button" disabled={passkeyLoading} aria-busy={passkeyLoading}>
                  <FiKey aria-hidden="true" />
                  {passkeyLoading ? 'Signing In...' : 'Sign In with Passkey'}
                </Button>
              )}

              {capabilities?.methods.email.enabled && (
                <>
                  <Button
                    variant={capabilities.methods.passkey.enabled ? 'outline-secondary' : 'primary'}
                    onClick={() => setShowLoginModal(true)}
                    className="login-button"
                  >
                    <FiMail aria-hidden="true" />
                    Sign In with Email
                  </Button>
                  {capabilities.features.registrationEmailConfirmation.enabled ? (
                    <Button variant="outline-secondary" onClick={() => setShowSignUpModal(true)} className="login-button">
                      <FiUserPlus aria-hidden="true" />
                      Sign Up
                    </Button>
                  ) : null}
                  {capabilities.features.passwordRecovery.enabled ? (
                    <div className="login-links">
                      <button
                        className="login-link"
                        type="button"
                        onClick={() => setShowForgotPassword(true)}
                      >
                        Forgot password?
                      </button>
                      <Link className="login-link" to="/recover-account">
                        Need account recovery email?
                      </Link>
                    </div>
                  ) : null}
                  {(capabilities.methods.microsoft.enabled
                    || capabilities.methods.apple.enabled
                    || capabilities.methods.google.enabled) && (
                    <div className="login-divider" aria-hidden="true">
                      <hr />
                      <span>OR</span>
                      <hr />
                    </div>
                  )}
                </>
              )}

              {capabilities?.methods.microsoft.enabled && (
                <Button variant="outline-secondary" className="login-button" onClick={handleMsalLogin}>
                  <img src={MICROSOFT_LOGO_SRC} alt="" /> Continue with Microsoft
                </Button>
              )}

              {capabilities?.methods.apple.enabled && (
                <Button variant="outline-secondary" className="login-button" onClick={handleAppleLogin}>
                  <img src={APPLE_LOGO_SRC} alt="" /> Continue with Apple
                </Button>
              )}

              {/* Pause during verification so canceling it starts a fresh Google sign-in challenge. */}
              {capabilities?.methods.google.enabled && capabilities.methods.google.clientId && (
                <GoogleIdentityButton
                  clientId={capabilities.methods.google.clientId}
                  challengeScope="login"
                  createChallenge={createGoogleLoginChallenge}
                  complete={completeGoogleLogin}
                  disabled={pendingTotpChallenge?.primaryAuthMethod === 'federated'}
                  focusOnLoad={requestedLoginMethod === 'google'}
                  theme={theme}
                  preloadBothThemes
                  uxMode={useGoogleRedirect && capabilities.methods.google.redirectUri ? 'redirect' : 'popup'}
                  loginUri={capabilities.methods.google.redirectUri}
                  stateCookieDomain={capabilities.methods.google.stateCookieDomain}
                  onClick={() => {
                    persistPostLoginRedirect(POST_LOGIN_REDIRECT_STORAGE_KEY, searchParams.get('redirect'));
                    persistGoogleRedirectReturn();
                  }}
                  onError={handleGoogleError}
                />
              )}
            </div>
          </div>
          <p className="login-page__copyright">© {new Date().getFullYear()} GAIA Framework</p>
        </section>
      </main>

      <LoginModal
        show={showLoginModal}
        title={loginModalTitle}
        handleClose={() => setShowLoginModal(false)}
        handleLogin={handleTraditionalLogin}
      />

      <SignUpModal
        show={showSignUpModal}
        handleClose={() => setShowSignUpModal(false)}
        handleSignUp={handleSignUp}
      />

      {showForgotPassword && (
        <ForgotPasswordModal
          show={showForgotPassword}
          handleClose={() => setShowForgotPassword(false)}
        />
      )}

      <LoginTotpChallengeModal
        show={!!pendingTotpChallenge}
        backupCodesRemaining={pendingTotpChallenge?.backupCodesRemaining}
        code={totpCode}
        loading={totpLoading}
        error={totpError}
        onCodeChange={setTotpCode}
        onSubmit={handleCompleteTotpLogin}
        onCancel={handleCancelTotpLogin}
      />
    </div>
  );
};

export default LoginPage;
