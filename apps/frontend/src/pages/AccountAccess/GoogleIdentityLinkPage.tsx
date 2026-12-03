import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { GoogleIdentityButton, type GoogleIdentityChallenge } from '@gaia-framework/auth-ui';
import { ApiClientError, AuthService } from '../../services/AuthService';
import {
  createNativeAccountAccessResultUrl,
  isValidNativeAccountAccessReturn,
  replaceNativeAccountAccessLocation,
} from './nativeAccountAccessReturn';
import AccountAccessPanel from './AccountAccessPanel';

type PageState = 'loading' | 'ready' | 'completing' | 'success' | 'error';

export const isValidLoopbackReturn = (value: string): boolean => {
  return isValidNativeAccountAccessReturn(value);
};

const createNonce = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};

const readyMessage = 'Choose the Google account you want to use to sign in to GAIA.';

const GoogleIdentityLinkPage: React.FC = () => {
  const initial = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return {
      linkToken: params.get('link_token') ?? '',
      nonce: params.get('nonce') || createNonce(),
      returnUri: params.get('return_uri') ?? '',
    };
  }, []);
  const authService = useMemo(() => new AuthService(), []);
  const [state, setState] = useState<PageState>('loading');
  const [clientId, setClientId] = useState('');
  const [successReturn, setSuccessReturn] = useState('');
  const [message, setMessage] = useState('Loading Google sign-in…');
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const challenge = useMemo<GoogleIdentityChallenge>(() => ({
    challengeToken: initial.linkToken,
    nonce: initial.nonce,
    expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
  }), [initial.linkToken, initial.nonce]);

  useEffect(() => {
    window.history.replaceState(null, document.title, '/account-access/google/link');
    if (!initial.linkToken || !isValidLoopbackReturn(initial.returnUri)) {
      setState('error');
      setMessage('This Account Access request is invalid or incomplete. Return to GAIA and try again.');
      return;
    }
    void authService.getCapabilities()
      .then(capabilities => {
        const google = capabilities.methods.google;
        if (!google.enabled || !google.clientId) throw new Error('Google identity linking is unavailable.');
        setClientId(google.clientId);
        setState('ready');
        setMessage(readyMessage);
      })
      .catch(() => {
        setState('error');
        setMessage('Google identity linking is unavailable. Return to GAIA and try again.');
      });
  }, [authService, initial.linkToken, initial.returnUri]);

  const returnToGaia = useCallback((status: 'success' | 'error', error?: string, code?: string | null) => {
    window.location.replace(createNativeAccountAccessResultUrl(
      initial.returnUri,
      'google',
      status,
      error,
      code,
    ));
  }, [initial.returnUri]);

  const complete = useCallback(async (credential: string) => {
    setState('completing');
    setMessage('Linking your Google account...');
    try {
      const result = await authService.completeGoogleHostedLink({
        linkToken: initial.linkToken,
        nonce: challenge.nonce,
        credential,
      });
      const target = createNativeAccountAccessResultUrl(result.returnUri, 'google', 'success');
      setSuccessReturn(target);
      setState('success');
      setMessage('Google sign-in was added to your GAIA account.');
      replaceNativeAccountAccessLocation(target);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Google could not be linked.';
      setErrorCode(error instanceof ApiClientError ? error.code ?? null : null);
      setState('error');
      setMessage(error instanceof ApiClientError && error.code === 'google_account_not_allowed'
        ? 'Use a Google account approved for this server, or ask its administrator to add your email address.'
        : detail);
    }
  }, [authService, challenge.nonce, initial.linkToken]);

  const canChooseAgain = state === 'error' && errorCode === 'google_account_not_allowed';
  return (
    <AccountAccessPanel
      title={canChooseAgain ? 'Google account isn’t allowed' : 'Add Google sign-in'}
      message={message}
    >
      {state === 'ready' && clientId && (
        <GoogleIdentityButton
          clientId={clientId}
          challengeScope={`hosted-link:${challenge.challengeToken}`}
          createChallenge={() => Promise.resolve(challenge)}
          complete={complete}
          theme="light"
          onError={error => {
            setState('error');
            setMessage(error instanceof Error ? error.message : 'Google could not be opened.');
          }}
        />
      )}
      {state === 'success' && (
        <a className="btn login-button login-button--primary" href={successReturn}>Return to GAIA</a>
      )}
      {canChooseAgain && (
        <button type="button" className="btn login-button login-button--primary" onClick={() => {
          setErrorCode(null);
          setMessage(readyMessage);
          setState('ready');
        }}>
          Choose another account
        </button>
      )}
      {state === 'error' && isValidLoopbackReturn(initial.returnUri) && (
        <button
          type="button"
          className={`btn login-button login-button--${canChooseAgain ? 'secondary' : 'primary'}`}
          onClick={() => returnToGaia('error', message, errorCode)}
        >
          Return to GAIA
        </button>
      )}
    </AccountAccessPanel>
  );
};

export default GoogleIdentityLinkPage;
