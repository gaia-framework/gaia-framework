import { Button } from 'react-bootstrap';
import { FaUnlink } from 'react-icons/fa';
import type { ConnectedAccount } from '../types';
import { connectionLabel } from '../utils';

interface Props {
  account: ConnectedAccount;
  disabled: boolean;
  onRequest(provider: string, accountId: string, username: string, authType?: string): void;
}

export default function DisconnectButton({ account, disabled, onRequest }: Readonly<Props>) {
  const { provider, providerAccountId, providerAccountUsername, authType } = account;
  const name = connectionLabel(authType);
  const authorization = authType === 'app_oauth';
  const action = authorization ? 'Remove authorization' : `Disconnect ${name}`;
  const label = providerAccountUsername
    ? `${action} for ${providerAccountUsername}`
    : 'Cannot disconnect an unknown account';

  return (
    <Button
      className={authorization ? 'integration-remove-grant' : 'integration-disconnect'}
      variant="link"
      title={label}
      aria-label={label}
      disabled={disabled || !providerAccountUsername}
      onClick={() => providerAccountUsername && onRequest(
        provider, providerAccountId ?? providerAccountUsername, providerAccountUsername, authType,
      )}
    >
      {authorization ? action : <FaUnlink aria-hidden="true" />}
    </Button>
  );
}
