import React, { useEffect, useMemo, useRef } from 'react';
import '../LoginPage/LoginPage.css';
import { AuthService } from '../../services/AuthService';
import { UserService } from '../../services/UserService';
import { useAuth } from '../../hooks';
import logger from '../../utils/logger';
import {
  TOTP_CHALLENGE_STORAGE_KEY,
  clearGoogleRedirectReturn,
  consumeGoogleRedirectReturn,
  replaceGoogleRedirectLocation,
  storeGoogleRedirectError,
} from '../../utils/googleRedirectFlow';

const GoogleRedirectCompletionPage: React.FC = () => {
  const authService = useMemo(() => new AuthService(), []);
  const userService = useMemo(() => new UserService(), []);
  const started = useRef(false);
  const {
    setRole,
    setAuthProvider,
    setAccessToken,
    setUseCookies,
    setLoggedIn,
    setCurrentUser,
    login,
  } = useAuth();

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const returnToLogin = (message?: string) => {
      if (message) storeGoogleRedirectError(message);
      replaceGoogleRedirectLocation(consumeGoogleRedirectReturn());
    };

    void authService.consumeGoogleRedirectResult()
      .then(async result => {
        if (result.kind === 'error') {
          returnToLogin(result.message);
          return;
        }
        if (result.kind === 'totp') {
          sessionStorage.setItem(TOTP_CHALLENGE_STORAGE_KEY, JSON.stringify(result.challenge));
          clearGoogleRedirectReturn();
          replaceGoogleRedirectLocation('/login');
          return;
        }

        const user = await userService.getMe();
        if (!user) throw new Error('Authenticated user could not be loaded.');
        clearGoogleRedirectReturn();
        setRole(user.role);
        setCurrentUser(user);
        setAuthProvider('google');
        setAccessToken('');
        setUseCookies(true);
        setLoggedIn(true);
        await login();
      })
      .catch(error => {
        logger.error('Google redirect sign-in could not be completed.', {
          category: error instanceof Error && 'code' in error ? String(error.code) : 'google_redirect_failed',
        });
        returnToLogin(error instanceof Error ? error.message : 'Google authentication could not be completed. Please try again.');
      });
  }, [authService, login, setAccessToken, setAuthProvider, setCurrentUser, setLoggedIn, setRole, setUseCookies, userService]);

  return (
    <main className="native-oauth-transition" aria-live="polite" aria-busy="true">
      <img className="native-oauth-transition__logo" src={`${import.meta.env.BASE_URL}gaia-mark.svg`} alt="" />
      <h1>GAIA</h1>
      <p>Completing Google sign-in...</p>
    </main>
  );
};

export default GoogleRedirectCompletionPage;
