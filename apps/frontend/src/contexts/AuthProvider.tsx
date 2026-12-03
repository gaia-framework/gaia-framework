import React, { useCallback, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { config } from "../config/config";
import { AuthService, consumePostLoginRedirect } from "../services/AuthService";
import { UserService } from "../services/UserService";
import logger from "../utils/logger";
import { ensureMsalInitialized, msalClient } from "../lib/auth/msalClient";
import { AuthContext, type AuthProviderType } from "./AuthContext";
import { toast } from "react-toastify";
import {
  SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY,
} from '../constants/selfServiceVerification';
import { POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY } from '../constants/postLogout';
import {
  getIdentityLinkResultMessage,
  storeIdentityLinkResult,
  type IdentityLinkStatus,
} from '../constants/identityLinkResult';
import { getCliOAuthAuthorizeRequest, navigateToPostLoginRedirect } from "../utils/postLoginRedirect";
import type { CurrentUser } from '@gaia-framework/browser-sdk';

const POST_LOGIN_REDIRECT_STORAGE_KEY = "gaia.post_login_redirect";
const EXTERNAL_CLAIM_TOKEN_STORAGE_KEY = "gaia.external_identity_claim.token";
const EXTERNAL_CLAIM_PROVIDER_STORAGE_KEY = "gaia.external_identity_claim.provider";
const EXTERNAL_UNLINK_TOKEN_STORAGE_KEY = "gaia.external_identity_unlink.token";
const EXTERNAL_UNLINK_PROVIDER_STORAGE_KEY = "gaia.external_identity_unlink.provider";
const ANDROID_ACCOUNT_ACCESS_CALLBACK_PATH = '/account-access/native/android/callback';

const isStaleExternalClaimError = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  return /invalid or expired external identity claim token/i.test(message);
};

const isUnauthenticatedError = (error: unknown): error is { status: 401 } =>
  typeof error === "object"
  && error !== null
  && "status" in error
  && error.status === 401;

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [accessToken, setAccessToken] = React.useState("");
  const [useCookies, setUseCookies] = React.useState<boolean>(false);
  const [role, setRole] = React.useState<string>("");
  const [currentUser, setCurrentUser] = React.useState<CurrentUser | null>(null);
  const [authProvider, setAuthProvider] = React.useState<AuthProviderType>(null);
  const [loggedIn, setLoggedIn] = React.useState<boolean>(false);
  const [authResolved, setAuthResolved] = React.useState<boolean>(false);

  const navigate = useNavigate();
  const authService = useMemo(() => new AuthService(), []);
  const authorizeSocket = useCallback((socket: WebSocket) => authService.authorizeSocket(socket), [authService]);
  const userService = useMemo(() => new UserService(), []);
  const identityLinkToastHandledRef = React.useRef(false);
  const externalClaimCompletionRef = React.useRef(false);

  useEffect(() => {
    const message = sessionStorage.getItem(POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY);
    if (!message) {
      return;
    }

    toast.success(message);
    sessionStorage.removeItem(POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY);
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    const claimToken = url.searchParams.get('claimToken');
    const claimProvider = url.searchParams.get('claimProvider');
    const unlinkToken = url.searchParams.get('unlinkToken');
    const unlinkProvider = url.searchParams.get('unlinkProvider');

    if (!claimToken && !unlinkToken) {
      return;
    }

    if (claimToken) {
      sessionStorage.setItem(EXTERNAL_CLAIM_TOKEN_STORAGE_KEY, claimToken);
    }
    if (claimProvider && claimToken) {
      sessionStorage.setItem(EXTERNAL_CLAIM_PROVIDER_STORAGE_KEY, claimProvider);
    }
    if (unlinkToken) {
      sessionStorage.setItem(EXTERNAL_UNLINK_TOKEN_STORAGE_KEY, unlinkToken);
    }
    if (unlinkProvider && unlinkToken) {
      sessionStorage.setItem(EXTERNAL_UNLINK_PROVIDER_STORAGE_KEY, unlinkProvider);
    }

    url.searchParams.delete('claimToken');
    url.searchParams.delete('claimProvider');
    url.searchParams.delete('unlinkToken');
    url.searchParams.delete('unlinkProvider');
    window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    if (identityLinkToastHandledRef.current) {
      return;
    }

    const url = new URL(window.location.href);
    const linkStatus = url.searchParams.get('linkStatus');
    const linkProvider = url.searchParams.get('linkProvider');
    const error = url.searchParams.get('error');
    const errorCode = url.searchParams.get('errorCode');

    if (!linkStatus || url.pathname === ANDROID_ACCOUNT_ACCESS_CALLBACK_PATH) {
      return;
    }

    identityLinkToastHandledRef.current = true;
    const normalizedStatus: IdentityLinkStatus = linkStatus === 'success' ? 'success' : 'error';
    const message = getIdentityLinkResultMessage(normalizedStatus, linkProvider, error, errorCode);

    storeIdentityLinkResult({
      provider: linkProvider,
      status: normalizedStatus,
      message,
      errorCode,
    });

    url.searchParams.delete('linkStatus');
    url.searchParams.delete('linkProvider');
    url.searchParams.delete('error');
    url.searchParams.delete('errorCode');
    window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    const verificationStatus = url.searchParams.get('selfServiceVerificationStatus');
    const verificationProvider = url.searchParams.get('selfServiceVerificationProvider');
    const verificationProviderUserId = url.searchParams.get('selfServiceVerificationProviderUserId');
    const verificationToken = url.searchParams.get('selfServiceVerificationToken');
    const verificationExpiresAt = url.searchParams.get('selfServiceVerificationExpiresAt');
    const error = url.searchParams.get('error');

    if (!verificationStatus) {
      return;
    }

    if (verificationStatus === 'success' && verificationToken && verificationProvider && verificationExpiresAt) {
      sessionStorage.setItem(SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY, verificationToken);
      sessionStorage.setItem(SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY, verificationProvider);
      if (verificationProviderUserId) {
        sessionStorage.setItem(SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY, verificationProviderUserId);
      } else {
        sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY);
      }
      sessionStorage.setItem(SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY, verificationExpiresAt);
      toast.success(`${verificationProvider === 'msentra' ? 'Microsoft' : 'Apple'} verification complete.`);
    } else {
      toast.error(error ?? `Failed to verify ${verificationProvider ?? 'identity provider'}.`);
    }

    url.searchParams.delete('selfServiceVerificationStatus');
    url.searchParams.delete('selfServiceVerificationProvider');
    url.searchParams.delete('selfServiceVerificationProviderUserId');
    url.searchParams.delete('selfServiceVerificationToken');
    url.searchParams.delete('selfServiceVerificationExpiresAt');
    url.searchParams.delete('error');
    window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    if (!authResolved || !loggedIn || externalClaimCompletionRef.current) {
      return;
    }

    const claimToken = sessionStorage.getItem(EXTERNAL_CLAIM_TOKEN_STORAGE_KEY);
    if (!claimToken) {
      return;
    }

    externalClaimCompletionRef.current = true;

    void (async () => {
      const provider = sessionStorage.getItem(EXTERNAL_CLAIM_PROVIDER_STORAGE_KEY) ?? 'external account';

      try {
        await authService.completeExternalIdentityClaim(claimToken);
        sessionStorage.removeItem(EXTERNAL_CLAIM_TOKEN_STORAGE_KEY);
        sessionStorage.removeItem(EXTERNAL_CLAIM_PROVIDER_STORAGE_KEY);
        toast.success(`${provider} linked successfully.`);
      } catch (error) {
        if (isStaleExternalClaimError(error)) {
          logger.info('Ignoring stale external identity claim token after restoring an authenticated session.');
          sessionStorage.removeItem(EXTERNAL_CLAIM_TOKEN_STORAGE_KEY);
          sessionStorage.removeItem(EXTERNAL_CLAIM_PROVIDER_STORAGE_KEY);
          return;
        }

        logger.error('Failed to complete external identity claim:', error);
        toast.error(error instanceof Error ? error.message : `Failed to link ${provider}.`);
      } finally {
        externalClaimCompletionRef.current = false;
      }
    })();
  }, [authResolved, loggedIn, authService]);

  const login = useCallback(async () => {
    const redirect = consumePostLoginRedirect(POST_LOGIN_REDIRECT_STORAGE_KEY, window.location.search);
    const completeRedirect = async () => {
      if (!redirect) {
        return false;
      }

      const cliOAuthRequest = getCliOAuthAuthorizeRequest(redirect);
      if (!cliOAuthRequest) {
        navigateToPostLoginRedirect(redirect, navigate);
        return true;
      }

      const { redirectTo } = await authService.completeCliOAuthAuthorization(
        cliOAuthRequest,
      );
      window.location.assign(redirectTo);
      return true;
    };

    try {
      if (await completeRedirect()) {
        return;
      }

      navigate('/', { replace: true });
    } catch (error) {
      logger.error("Error completing post-login flow:", error);
      if (redirect) {
        toast.error(error instanceof Error ? error.message : "Unable to complete sign in redirect.");
        navigate('/', { replace: true });
        return;
      }

      navigate('/', { replace: true });
    }
  }, [navigate, authService]);

  useEffect(() => {
    let cancelled = false;

    const restoreAuthState = async () => {
      try {
        await authService.getCurrentSession();
        const cookieUser = await userService.getMe();
        if (cookieUser && !cancelled) {
          setCurrentUser(cookieUser);
          setRole(cookieUser.role);
          setUseCookies(true);
          setLoggedIn(true);
          setAuthResolved(true);
          return;
        }

        if (!cancelled) {
          setLoggedIn(false);
          setCurrentUser(null);
          setAccessToken('');
          setUseCookies(false);
        }
      } catch (error) {
        if (!isUnauthenticatedError(error)) {
          logger.error('Error restoring auth state:', error);
        }
        if (!cancelled) {
          setLoggedIn(false);
          setCurrentUser(null);
          setAccessToken('');
          setUseCookies(false);
        }
      } finally {
        if (!cancelled) {
          setAuthResolved(true);
        }
      }
    };

    void restoreAuthState();

    return () => {
      cancelled = true;
    };
  }, [authService, userService]);


  const clearAuthState = useCallback(() => {
    setAccessToken("");
    setLoggedIn(false);
    setUseCookies(false);
    setRole("");
    setCurrentUser(null);
  }, [setAccessToken, setLoggedIn, setUseCookies]);

  const logout = useCallback(async () => {
    try {
      await authService.logout();
      clearAuthState();

      const postLogoutMessage = sessionStorage.getItem(POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY);

      if (authProvider === 'msal' && config.gaiaAuthEntraSsoLogoutEnabled) {
        await ensureMsalInitialized();

        const account =
          msalClient.getActiveAccount() ??
          msalClient.getAllAccounts()[0];

        await msalClient.logoutRedirect({
          account,
          postLogoutRedirectUri: config.logoutRedirectUri,
        });

        await msalClient.clearCache().catch(() => logger.warn('Microsoft sign-out returned, but the local account cache could not be cleared.'));

        // logoutRedirect navigates away, no need to navigate manually
        return;
      }

      if (postLogoutMessage) {
        toast.success(postLogoutMessage);
        sessionStorage.removeItem(POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY);
      }

      navigate('/', { replace: true });
    } catch (error: any) {
      sessionStorage.removeItem(POST_LOGOUT_SUCCESS_MESSAGE_STORAGE_KEY);
      logger.debug(`Logout error: ${error.message}`);
      logger.error(`Logout cancelled`);
    }
  }, [navigate, authProvider, authService, clearAuthState]);

  const contextValue = useMemo(() => ({
    authorizeSocket,
    accessToken,
    setAccessToken,
    useCookies,
    setUseCookies,
    role,
    setRole,
    currentUser,
    setCurrentUser,
    authProvider,
    setAuthProvider,
    loggedIn,
    authResolved,
    setLoggedIn,
    login,
    logout,
    clearAuthState
  }), [
    authorizeSocket,
    accessToken,
    useCookies,
    role,
    currentUser,
    authProvider,
    loggedIn,
    authResolved,
    login,
    logout,
    clearAuthState
  ]);

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
};
