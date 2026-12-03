import React from 'react';
import type { ConnectedAccount } from '../types';
import AccountTile from './AccountTitle';

type Props = {
  accounts: ConnectedAccount[];
  actionLoading: string | null;

  onSetPrimary: (provider: string, providerAccountId: string) => void;
  onRequestDisconnect: (provider: string, providerAccountId: string, providerAccountUsername: string, authType?: string) => void;
};

const AccountsList: React.FC<Props> = ({ accounts, actionLoading, onSetPrimary, onRequestDisconnect }) => {
  return (
    <div className="accounts-list">
      {accounts.map((acc) => (
        <AccountTile
          key={acc.providerAccountId}
          acc={acc}
          actionLoading={actionLoading}
          onSetPrimary={onSetPrimary}
          onRequestDisconnect={onRequestDisconnect}
        />
      ))}
    </div>
  );
};

export default AccountsList;
