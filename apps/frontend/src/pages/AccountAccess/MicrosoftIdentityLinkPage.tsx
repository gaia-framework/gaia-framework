import { useEffect, useState } from 'react';
import { config } from '../../config/config';
import {
  ensureMsalInitialized,
  msalClient,
  presentMicrosoftAuthenticationError,
  resolveMicrosoftAuthority,
} from '../../lib/auth/msalClient';
import { AuthService } from '../../services/AuthService';
import AccountAccessPanel from './AccountAccessPanel';
import {
  isValidNativeAccountAccessReturn,
  MICROSOFT_LINK_OUTCOME_STATE,
  MSENTRA_LINK_TOKEN_STORAGE_KEY,
  NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY,
} from './nativeAccountAccessReturn';

export default function MicrosoftIdentityLinkPage() {
  const [request] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const linkToken = params.get('link_token');
    const returnUri = params.get('return_uri');
    return linkToken && returnUri && isValidNativeAccountAccessReturn(returnUri)
      ? { linkToken, returnUri, detailedResult: params.get('link_result') === 'v1' }
      : null;
  });
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    window.history.replaceState(null, document.title, '/account-access/microsoft/link');
    if (!request) return;
    const { linkToken, returnUri, detailedResult } = request;
    let active = true;

    async function openMicrosoft() {
      let storedToken = false;
      try {
        const { methods } = await new AuthService().getCapabilities();
        if (!active) return;
        if (!methods.microsoft.enabled) {
          setError('Microsoft sign-in is unavailable on this server.');
          return;
        }
        await ensureMsalInitialized();
        if (!active) return;
        sessionStorage.setItem(MSENTRA_LINK_TOKEN_STORAGE_KEY, linkToken);
        storedToken = true;
        sessionStorage.setItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY, returnUri);
        await msalClient.loginRedirect({
          scopes: config.scopes,
          authority: resolveMicrosoftAuthority(methods.microsoft.authority),
          prompt: 'select_account',
          ...(detailedResult ? { state: MICROSOFT_LINK_OUTCOME_STATE } : {}),
          redirectStartPage: new URL('/auth/callback', window.location.origin).href,
        });
      } catch (cause) {
        if (storedToken && sessionStorage.getItem(MSENTRA_LINK_TOKEN_STORAGE_KEY) === linkToken) {
          sessionStorage.removeItem(MSENTRA_LINK_TOKEN_STORAGE_KEY);
          sessionStorage.removeItem(NATIVE_ACCOUNT_ACCESS_RETURN_STORAGE_KEY);
        }
        if (active) setError(presentMicrosoftAuthenticationError(cause).message);
      }
    }

    void openMicrosoft();
    return () => { active = false; };
  }, [request, attempt]);

  function retry() {
    setError('');
    setAttempt(previous => previous + 1);
  }

  const message = request
    ? error || 'Opening Microsoft account selection…'
    : 'Open Account Access in GAIA to start a new linking request.';
  return (
    <AccountAccessPanel title="Add Microsoft sign-in" message={message}>
      {request && error && (
        <button type="button" className="btn login-button login-button--provider" onClick={retry}>
          <img src={`${import.meta.env.BASE_URL}microsoft_logo.svg`} alt="" />
          <span>Try again</span>
        </button>
      )}
    </AccountAccessPanel>
  );
}
