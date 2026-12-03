import React, { useEffect, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../hooks/useAuth";
import { AuthService } from "../../services/AuthService";
import { ApiClientError } from "../../services/AuthService";
import { UserService } from "../../services/UserService";
import logger from "../../utils/logger";
import { ensureMsalInitialized, msalClient, presentMicrosoftAuthenticationError } from "../../lib/auth/msalClient";
import { config } from "../../config/config";
import { toast } from "react-toastify";
import { PENDING_DELETION_RECOVERY_HINT_STORAGE_KEY } from '../../constants/accountRecovery';
import { isAdminRole } from '../../utils/authUtils';

const TOTP_CHALLENGE_STORAGE_KEY = 'gaia.admin.auth.totp.challenge';
const MSENTRA_LINK_TOKEN_STORAGE_KEY = 'gaia.identity_link.msentra';

const AuthCallbackPage: React.FC = () => {
  const navigate = useNavigate();
  const { setRole, setAuthProvider, setAccessToken, setUseCookies, setLoggedIn, setCurrentUser, login } = useAuth();

  const authService = useMemo(() => new AuthService(), []);
  const userService = useMemo(() => new UserService(), []);
  const hasRun = useRef(false);

  useEffect(() => {
    const run = async () => {
      try {
        await ensureMsalInitialized();

        const result = await msalClient.handleRedirectPromise({
          navigateToLoginRequestUrl: false
        });

        if (!result) {
          navigate("/", { replace: true });
          return;
        }

        if (hasRun.current) return;
        hasRun.current = true;

        if (result.account) {
          msalClient.setActiveAccount(result.account);
        }

        let msalAccessToken = result.accessToken;
        if (!msalAccessToken) {
          const account = msalClient.getActiveAccount();
          if (!account) throw new Error("No active MSAL account after redirect.");
          const tokenResult = await msalClient.acquireTokenSilent({
            account,
            scopes: config.scopes,
          });
          msalAccessToken = tokenResult.accessToken;
        }

        const linkToken = sessionStorage.getItem(MSENTRA_LINK_TOKEN_STORAGE_KEY);
        const response = linkToken
          ? await authService.completeMsalLink(msalAccessToken, linkToken)
          : await authService.loginWithMsal(msalAccessToken);

        if (linkToken) {
          sessionStorage.removeItem(MSENTRA_LINK_TOKEN_STORAGE_KEY);
          toast.success('Microsoft account linked.');
        }

        if ('requiresTotp' in response && response.requiresTotp) {
          setAccessToken('');
          setUseCookies(false);
          setLoggedIn(false);
          setRole('');
          setAuthProvider(null);
          setCurrentUser(null);
          sessionStorage.setItem(TOTP_CHALLENGE_STORAGE_KEY, JSON.stringify(response));
          toast.info('Authenticator app verification is required to finish signing in.');
          navigate('/login', { replace: true });
          return;
        }

        const user = await userService.getMe();
        if (!user) throw new Error("User not found");
        if (!isAdminRole(user.role)) {
          try {
            await authService.logout();
          } catch (error) {
            logger.info('Ignoring logout failure while rejecting a non-administrator session.', error);
          }
          setAccessToken('');
          setUseCookies(false);
          setLoggedIn(false);
          setRole('');
          setAuthProvider(null);
          setCurrentUser(null);

          toast.error('Microsoft sign-in succeeded. Ask a GAIA administrator to grant this account admin access.');
          navigate('/login', { replace: true });
          return;
        }

        setRole(user.role ?? '');
        setCurrentUser(user);
        setAuthProvider("msal");
        setUseCookies(true);
        setAccessToken('');
        setLoggedIn(true);

        await login();
      } catch (e) {
        sessionStorage.removeItem(MSENTRA_LINK_TOKEN_STORAGE_KEY);
        if (e instanceof ApiClientError) {
          if (e.code === 'account_pending_deletion') {
            sessionStorage.setItem(PENDING_DELETION_RECOVERY_HINT_STORAGE_KEY, e.message);
          }
          toast.error(e.message);
        } else {
          toast.error(presentMicrosoftAuthenticationError(e).message);
        }
        logger.error("Microsoft authentication callback failed.", {
          category: e instanceof ApiClientError ? (e.code ?? 'gaia_authentication_failed') : presentMicrosoftAuthenticationError(e).code,
        });
        navigate("/login", { replace: true });
      }
    };

    void run();
  }, [
    navigate,
    authService,
    userService,
    setRole,
    setAuthProvider,
    setAccessToken,
    setUseCookies,
    setLoggedIn,
    login,
  ]);

  return <div className="admin-route-loading" role="status">Loading GAIA Admin…</div>;
};

export default AuthCallbackPage;
