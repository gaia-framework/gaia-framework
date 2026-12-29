import { useEffect, useState } from 'react';
import { Alert, Button } from '@mui/material';
import type { AdminCredentialVerification } from '@gaia-framework/browser-sdk';
import { useAuth } from '../../hooks/useAuth';
import { useServices } from '../../hooks/useServices';
import { config } from '../../config/config';
import { isPasskeySupported } from '../../lib/auth/passkeys';

export default function BotServiceVerificationNotice({ onSetUpPasskey }: Readonly<{ onSetUpPasskey: () => void }>) {
  const { apiKeyService } = useServices();
  const { currentUser } = useAuth();
  const [status, setStatus] = useState<AdminCredentialVerification | 'loading' | 'unavailable'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setStatus('loading');
    apiKeyService.getCredentialVerification().then(
      result => { if (active) setStatus(result); },
      () => { if (active) setStatus('unavailable'); },
    );

    return () => { active = false; };
  }, [apiKeyService, attempt]);

  if (status === 'loading') return <p role="status">Checking verification requirements…</p>;
  if (status === 'unavailable') {
    return (
      <Alert severity="warning" action={<Button color="inherit" onClick={() => setAttempt(n => n + 1)}>Retry</Button>}>
        Verification requirements could not be loaded. GAIA will check your session when you choose Create.
      </Alert>
    );
  }
  if (status.requiredLevel === null) return null;

  if (status.requiredLevel === 'elevated') {
    return (
      <Alert severity="info">
        Creating a bot key requires a verified admin session.
        {' '}{status.satisfied ? 'Your current sign-in meets this requirement.' : 'GAIA will ask you to verify again when you choose Create.'}
        {status.maxAgeMinutes > 0 && ` An interactive sign-in within the past ${status.maxAgeMinutes} minutes qualifies.`}
      </Alert>
    );
  }

  const hasPasskey = currentUser?.authenticators?.some(authenticator => authenticator.type === 'webauthn');
  const canSetUp = config.gaiaAuthPasskeyEnabled && isPasskeySupported();

  return (
    <Alert severity="info">
      A bot key keeps working after you sign out. GAIA requires passkey verification to confirm who is creating it.
      {status.satisfied ? ' Your session already meets this requirement.' : (
        <>
          {hasPasskey && isPasskeySupported() && ' Have your passkey ready when you choose Create.'}
          {!isPasskeySupported() && ' Open GAIA Admin in a browser that supports passkeys.'}
          {!hasPasskey && !config.gaiaAuthPasskeyEnabled && ' Ask your operator to enable passkey setup in GAIA Admin.'}
          {!hasPasskey && canSetUp && (
            <Button size="small" onClick={onSetUpPasskey}>Set up a passkey</Button>
          )}
        </>
      )}
    </Alert>
  );
}
