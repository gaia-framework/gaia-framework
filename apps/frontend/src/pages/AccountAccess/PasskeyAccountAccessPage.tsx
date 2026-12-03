import React, { useEffect, useMemo, useState } from 'react';
import { createPasskey, verifyWithPasskey } from '../../lib/auth/passkeys';
import { AuthService } from '../../services/AuthService';
import AccountAccessPanel from './AccountAccessPanel';
import {
  isValidNativeAccountAccessReturn,
  replaceNativeAccountAccessLocation,
} from './nativeAccountAccessReturn';

type PageState = 'ready' | 'working' | 'success' | 'error';

const PasskeyAccountAccessPage: React.FC = () => {
  const actionToken = useMemo(() => new URLSearchParams(window.location.search).get('action_token') ?? '', []);
  const authService = useMemo(() => new AuthService(), []);
  const [state, setState] = useState<PageState>(actionToken ? 'ready' : 'error');
  const [returnUrl, setReturnUrl] = useState('');
  const [message, setMessage] = useState(actionToken
    ? 'Continue with a passkey to complete this protected Account Access action.'
    : 'This Account Access request is invalid or incomplete. Return to GAIA and try again.');

  useEffect(() => {
    window.history.replaceState(null, document.title, '/account-access/passkeys');
  }, []);

  const complete = async () => {
    if (!actionToken || state === 'working') return;
    setState('working');
    setMessage('Waiting for your passkey...');
    try {
      const start = await authService.startHostedPasskeyAccountAccess(actionToken);
      const response = 'action' in start
        ? await verifyWithPasskey(start.options)
        : await createPasskey(start.options);
      const completion = await authService.completeHostedPasskeyAccountAccess(
        actionToken,
        start.challengeToken,
        response as unknown as Record<string, unknown>,
      );
      if (!isValidNativeAccountAccessReturn(completion.returnUri)) {
        setState('success');
        setMessage('Return to Account Access in GAIA to check the result.');
        return;
      }
      const target = new URL(completion.returnUri);
      target.searchParams.set('passkeyStatus', 'success');
      target.searchParams.set('passkeyAction', completion.action);
      setReturnUrl(target.href);
      setState('success');
      setMessage(completion.action === 'passkey_enrollment' ? 'Passkey added.' : 'Verification complete.');
      replaceNativeAccountAccessLocation(target.href);
    } catch (error) {
      setState('error');
      setMessage(error instanceof Error ? error.message : 'Passkey Account Access could not be completed.');
    }
  };

  return (
    <AccountAccessPanel title="Continue with a passkey" message={message}>
      {state === 'success' && returnUrl && (
        <a className="btn login-button login-button--primary" href={returnUrl}>
          Return to GAIA
        </a>
      )}
      {(state === 'ready' || state === 'error') && actionToken && (
        <button
          type="button"
          className="btn login-button login-button--primary"
          onClick={() => void complete()}
        >
          {state === 'error' ? 'Try again' : 'Continue with passkey'}
        </button>
      )}
    </AccountAccessPanel>
  );
};

export default PasskeyAccountAccessPage;
