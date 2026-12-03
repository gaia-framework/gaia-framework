import React, { useCallback, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "react-toastify";
import { AuthContext, type AuthProviderType } from "./AuthContext";
import { AuthService, consumePostLoginRedirect } from '../services/AuthService';
import {
  ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY,
  normalizeAdminPostLoginRedirect,
} from '../utils/credentialReauthentication';
import { UserService } from "../services/UserService";
import { isAdminRole } from "../utils/authUtils";
import logger from "../utils/logger";
import type { CurrentUser } from '@gaia-framework/browser-sdk';


export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [accessToken, setAccessToken] = React.useState("");
  const [useCookies, setUseCookies] = React.useState<boolean>(false);
  const [role, setRole] = React.useState<string>("");
  const [currentUser, setCurrentUser] = React.useState<CurrentUser | null>(null);
  const [authProvider, setAuthProvider] = React.useState<AuthProviderType>(null);
  const [loggedIn, setLoggedIn] = React.useState<boolean>(false);
  const [authResolved, setAuthResolved] = React.useState<boolean>(false);

  const navigate = useNavigate();
  const userService = useMemo(() => new UserService(), []);
  const authService = useMemo(() => new AuthService(), []);
  const identityLinkToastHandledRef = React.useRef(false);

  useEffect(() => {
    if (identityLinkToastHandledRef.current) {
      return;
    }

    const url = new URL(window.location.href);
    const linkStatus = url.searchParams.get('linkStatus');
    const linkProvider = url.searchParams.get('linkProvider');
    const error = url.searchParams.get('error');

    if (!linkStatus) {
      return;
    }

    identityLinkToastHandledRef.current = true;

    if (linkStatus === 'success') {
      toast.success(`${linkProvider ?? 'Identity'} linked successfully.`);
    } else {
      toast.error(error ?? `Failed to link ${linkProvider ?? 'identity'}.`);
    }

    url.searchParams.delete('linkStatus');
    url.searchParams.delete('linkProvider');
    url.searchParams.delete('error');
    window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const restoreAuthState = async () => {
      try {
        await authService.getCurrentSession();
        const cookieUser = await userService.getMe();
        if (cookieUser && isAdminRole(cookieUser.role) && !cancelled) {
          setCurrentUser(cookieUser);
          setRole(cookieUser.role ?? '');
          setUseCookies(true);
          setLoggedIn(true);
          setAuthResolved(true);
          return;
        }

        if (!cancelled) {
          setAccessToken('');
          setUseCookies(false);
          setLoggedIn(false);
          setRole('');
          setCurrentUser(null);
          setAuthProvider(null);
        }
      } catch (error) {
        logger.error('Error restoring admin auth state:', error);
        if (!cancelled) {
          setAccessToken('');
          setUseCookies(false);
          setLoggedIn(false);
          setRole('');
          setCurrentUser(null);
          setAuthProvider(null);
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
    setAccessToken('');
    setLoggedIn(false);
    setUseCookies(false);
    setRole('');
    setCurrentUser(null);
    setAuthProvider(null);
  }, []);

  const login = useCallback(async (requestedRedirect?: string | null) => {
    const storedRedirect = consumePostLoginRedirect(
      ADMIN_POST_LOGIN_REDIRECT_STORAGE_KEY,
      window.location.search,
    );
    const redirect = normalizeAdminPostLoginRedirect(requestedRedirect ?? storedRedirect);

    if (redirect) {
      navigate(redirect, { replace: true });
      return;
    }

    navigate('/users', { replace: true });
  }, [navigate]);

  const contextValue = React.useMemo(() => ({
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
    clearAuthState,
  }), [
    accessToken,
    useCookies,
    role,
    currentUser,
    authProvider,
    loggedIn,
    authResolved,
    login,
    clearAuthState,
  ]);

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
};
