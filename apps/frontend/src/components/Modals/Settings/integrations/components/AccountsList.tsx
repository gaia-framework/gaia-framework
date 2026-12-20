import React from 'react';
import type { ConnectedAccount } from '../types';
import AccountRow from './AccountRow';

type Props = {
  accounts: ConnectedAccount[];
  actionLoading: string | null;

  onSetPrimary: (provider: string, providerAccountId: string) => void;
  onRequestDisconnect: (provider: string, providerAccountId: string, providerAccountUsername: string, authType?: string) => void;
};

const AccountsList: React.FC<Props> = ({ accounts, actionLoading, onSetPrimary, onRequestDisconnect }) => {
  return (
    <ul className="integration-accounts" aria-label="Connected accounts">
      {accounts.map((acc) => (
        <AccountRow
          key={`${acc.authType}-${acc.providerAccountId ?? acc.providerAccountUsername}`}
          acc={acc}
          onlyAccount={accounts.length === 1}
          actionLoading={actionLoading}
          onSetPrimary={onSetPrimary}
          onRequestDisconnect={onRequestDisconnect}
        />
      ))}
    </ul>
  );
};

export default AccountsList;
