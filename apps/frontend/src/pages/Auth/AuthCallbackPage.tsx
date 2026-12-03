import AccountAccessPanel from '../AccountAccess/AccountAccessPanel';
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../hooks";
import { AuthService } from "../../services/AuthService";
import { ApiClientError } from "../../services/AuthService";
import { UserService } from "../../services/UserService";
import logger from "../../utils/logger";
import { ensureMsalInitialized, msalClient, presentMicrosoftAuthenticationError } from "../../lib/auth/msalClient";
import { config } from "../../config/config";
import { toast } from "react-toastify";
import {
  SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_REDIRECT_PENDING_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY,
  SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY,
} from '../../constants/selfServiceVerification';
import { PENDING_DELETION_RECOVERY_HINT_STORAGE_KEY } from '../../constants/accountRecovery';
import type { AuthLoginResponse } from '../../services/AuthService';
import {
  createNativeAccountAccessResultUrl,
  isValidNativeAccountAccessReturn,
  MICROSOFT_LINK_OUTCOME_STATE,
  MSENTRA_LINK_TOKEN_STORAGE_KEY,
  NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY,
  replaceNativeAccountAccessLocation,
} from '../AccountAccess/nativeAccountAccessReturn';
import { storeIdentityLinkResult } from '../../constants/identityLinkResult';

const EXTERNAL_CLAIM_TOKEN_STORAGE_KEY = "gaia.external_identity_claim.token";
const EXTERNAL_CLAIM_PROVIDER_STORAGE_KEY = "gaia.external_identity_claim.provider";
const TOTP_CHALLENGE_STORAGE_KEY = 'gaia.auth.totp.challenge';
const MICROSOFT_LINK_CONFIRMATION_FAILED_MESSAGE =
  'Microsoft returned to GAIA, but GAIA could not confirm whether the account was linked. Refresh Account Access before trying again.';

type MicrosoftIdentityLinkCompletion =
  | { status: 'success'; returnUri?: string; reconciled: boolean; outcome?: 'linked' | 'already_linked' }
  | { status: 'error'; code: string; message: string };

const completeMicrosoftIdentityLink = async (
  authService: Pick<AuthService, 'completeMsalLink'>,
  userService: Pick<UserService, 'getMe'>,
  msalAccessToken: string,
  linkToken: string,
  expectedProviderUserId?: string,
): Promise<MicrosoftIdentityLinkCompletion> => {
  try {
    const result = await authService.completeMsalLink(msalAccessToken, linkToken);
    return { status: 'success', returnUri: result.returnUri, reconciled: false, outcome: result.outcome };
  } catch (error) {
    if (error instanceof ApiClientError && (error.status === undefined || error.status < 500)) {
      return {
        status: 'error',
        code: error.code ?? 'identity_link_failed',
        message: error.message,
      };
    }

    try {
      const currentUser = await userService.getMe();
      const normalizedProviderUserId = expectedProviderUserId?.trim().toLowerCase();
      if (normalizedProviderUserId && currentUser?.identities.some(identity => (
        identity.provider === 'msentra'
        && identity.providerUserId.trim().toLowerCase() === normalizedProviderUserId
      ))) {
        return { status: 'success', reconciled: true };
      }
    } catch {
      // The completion result remains ambiguous when both acknowledgement and reconciliation fail.
    }

    return {
      status: 'error',
      code: 'identity_link_confirmation_failed',
      message: MICROSOFT_LINK_CONFIRMATION_FAILED_MESSAGE,
    };
  }
};

type Props = Record<string, never>;

const AuthCallbackPage: React.FC<Props> = () => {
  const navigate = useNavigate();
  const { setRole, setAuthProvider, setAccessToken, setUseCookies, setLoggedIn, setCurrentUser, login } = useAuth();

  const authService = useMemo(() => new AuthService(), []);
  const userService = useMemo(() => new UserService(), []);
  const hasRun = useRef(false);
  const [appReturn, setAppReturn] = useState<{ url: string; message: string } | null>(null);

  useEffect(() => {
    const returnToApp = (url: string, message: string) => {
      setAppReturn({ url, message });
      replaceNativeAccountAccessLocation(url);
    };
    const run = async () => {
      if (hasRun.current) return;
      hasRun.current = true;
      try {
        await ensureMsalInitialized();

        const result = await msalClient.handleRedirectPromise({
          navigateToLoginRequestUrl: false
        });
        
        if (!result) {
          navigate("/", { replace: true });
          return;
        }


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
        const storedNativeAccountAccessReturn = sessionStorage.getItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY);
        const verificationChallengeToken = sessionStorage.getItem(SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY);

        if (verificationChallengeToken) {
          const verification = await authService.completeMsalSelfServiceVerification(msalAccessToken, verificationChallengeToken);
          sessionStorage.setItem(SELF_SERVICE_VERIFICATION_TOKEN_STORAGE_KEY, verification.verificationToken);
          sessionStorage.setItem(SELF_SERVICE_VERIFICATION_PROVIDER_STORAGE_KEY, verification.provider);
          sessionStorage.setItem(SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY, verification.providerUserId);
          sessionStorage.setItem(SELF_SERVICE_VERIFICATION_EXPIRES_AT_STORAGE_KEY, verification.expiresAt);
          sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_REDIRECT_PENDING_STORAGE_KEY);
          sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY);
          const returnTo = sessionStorage.getItem(SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY) ?? '/';
          sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY);
          toast.success('Microsoft verification complete.');
          navigate(returnTo, { replace: true });
          return;
        }

        let response: AuthLoginResponse | undefined;
        if (linkToken) {
          const linkCompletion = await completeMicrosoftIdentityLink(
            authService,
            userService,
            msalAccessToken,
            linkToken,
            result.account?.localAccountId,
          );
          sessionStorage.removeItem(MSENTRA_LINK_TOKEN_STORAGE_KEY);
          sessionStorage.removeItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY);
          if (linkCompletion.status === 'error') {
            logger.warn('Microsoft identity link was not confirmed.', { category: linkCompletion.code });
            if (
              storedNativeAccountAccessReturn &&
              isValidNativeAccountAccessReturn(storedNativeAccountAccessReturn)
            ) {
              returnToApp(
                createNativeAccountAccessResultUrl(storedNativeAccountAccessReturn, 'msentra', 'error', linkCompletion.message, linkCompletion.code),
                linkCompletion.message,
              );
              return;
            }
            storeIdentityLinkResult({
              provider: 'msentra',
              status: 'error',
              message: linkCompletion.message,
              errorCode: linkCompletion.code,
            });
            try {
              await login();
            } catch {
              toast.error(linkCompletion.message);
              navigate('/', { replace: true });
            }
            return;
          }

          if (linkCompletion.reconciled) {
            logger.warn('Microsoft identity link acknowledgement failed after the identity was linked.', {
              category: 'identity_link_acknowledgement_failed',
            });
          }

          const successMessage = linkCompletion.outcome === 'already_linked'
            ? 'This Microsoft account is already linked.'
            : 'Microsoft linked successfully.';
          const nativeReturnUri = linkCompletion.returnUri ?? storedNativeAccountAccessReturn;
          if (nativeReturnUri && isValidNativeAccountAccessReturn(nativeReturnUri)) {
            try {
              const url = new URL(createNativeAccountAccessResultUrl(nativeReturnUri, 'msentra', 'success'));
              if (result.state === MICROSOFT_LINK_OUTCOME_STATE
                && url.pathname === '/account-access/native/android/callback'
                && url.searchParams.get('native_mode') === 'self_hosted'
                && (linkCompletion.outcome === 'linked' || linkCompletion.outcome === 'already_linked')) {
                url.searchParams.set('linkOutcome', linkCompletion.outcome);
              }
              returnToApp(url.href, successMessage);
            } catch {
              logger.warn('Microsoft identity linked, but the native Account Access return failed.', {
                category: 'identity_link_native_navigation_failed',
              });
              storeIdentityLinkResult({
                provider: 'msentra',
                status: 'success',
                message: successMessage,
              });
              toast.warning('Microsoft account linked, but GAIA could not return to the requesting app. Reopen GAIA there to review the linked account.');
              navigate('/', { replace: true });
            }
            return;
          }

          storeIdentityLinkResult({
            provider: 'msentra',
            status: 'success',
            message: successMessage,
          });
          try {
            await login();
          } catch {
            logger.warn('Microsoft identity linked, but Account Access navigation could not be restored.', {
              category: 'identity_link_navigation_failed',
            });
            toast.warning('Microsoft account linked, but GAIA could not reopen Account Access. Open Settings to review the linked account.');
            navigate('/', { replace: true });
          }
          return;
        } else {
          response = await authService.loginWithMsal(msalAccessToken);
        }

        if (response && 'requiresTotp' in response && response.requiresTotp) {
          sessionStorage.setItem(TOTP_CHALLENGE_STORAGE_KEY, JSON.stringify(response));
          toast.info('Authenticator app verification is required to finish signing in.');
          navigate('/', { replace: true });
          return;
        }

        const user = await userService.getMe();
        if (!user) throw new Error('Authenticated user could not be loaded.');

        setRole(user.role);
        setCurrentUser(user);
        setAuthProvider("msal");
        setUseCookies(true);
        setAccessToken('');
        setLoggedIn(true);

        await login();
      } catch (e) {
        const identityLinkPending = Boolean(sessionStorage.getItem(MSENTRA_LINK_TOKEN_STORAGE_KEY));
        const storedNativeAccountAccessReturn = sessionStorage.getItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY);
        sessionStorage.removeItem(MSENTRA_LINK_TOKEN_STORAGE_KEY);
        sessionStorage.removeItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY);
        sessionStorage.removeItem(EXTERNAL_CLAIM_TOKEN_STORAGE_KEY);
        sessionStorage.removeItem(EXTERNAL_CLAIM_PROVIDER_STORAGE_KEY);
        sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_REDIRECT_PENDING_STORAGE_KEY);
        sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_MSENTRA_CHALLENGE_STORAGE_KEY);
        sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_PROVIDER_USER_ID_STORAGE_KEY);
        sessionStorage.removeItem(SELF_SERVICE_VERIFICATION_RETURN_TO_STORAGE_KEY);
        if (e instanceof ApiClientError && e.code === 'account_pending_deletion') {
          sessionStorage.setItem(PENDING_DELETION_RECOVERY_HINT_STORAGE_KEY, e.message);
        }
        const failure = e instanceof ApiClientError
          ? { code: e.code ?? 'gaia_authentication_failed', message: e.message }
          : presentMicrosoftAuthenticationError(e);
        if (identityLinkPending) {
          const identityLinkFailure = {
            code: failure.code === 'authentication_canceled' ? 'identity_link_cancelled' : failure.code,
            message: failure.message,
          };
          logger.warn('Microsoft identity link callback failed.', { category: identityLinkFailure.code });
          if (
            storedNativeAccountAccessReturn &&
            isValidNativeAccountAccessReturn(storedNativeAccountAccessReturn)
          ) {
            returnToApp(
              createNativeAccountAccessResultUrl(storedNativeAccountAccessReturn, 'msentra', 'error', identityLinkFailure.message, identityLinkFailure.code),
              identityLinkFailure.message,
            );
            return;
          }
          storeIdentityLinkResult({
            provider: 'msentra',
            status: 'error',
            message: identityLinkFailure.message,
            errorCode: identityLinkFailure.code,
          });
          try {
            await login();
          } catch {
            toast.error(identityLinkFailure.message);
            navigate('/', { replace: true });
          }
          return;
        }
        logger.error("Microsoft authentication callback failed.", { category: failure.code });
        toast.error(failure.message);
        navigate("/", { replace: true });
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
    setCurrentUser,
    login,
  ]);

  if (appReturn) {
    return (
      <AccountAccessPanel title="Microsoft sign-in" message={appReturn.message}>
        <a className="btn login-button login-button--primary" href={appReturn.url}>Return to GAIA</a>
      </AccountAccessPanel>
    );
  }
  return <div style={{
    backgroundColor: "#181818",
    width: "100vw",
    height: "100vh",
    minHeight: "100vh"
  }}></div>;
};

export default AuthCallbackPage;
