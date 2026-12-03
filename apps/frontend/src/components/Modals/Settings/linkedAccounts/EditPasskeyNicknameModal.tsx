import React from 'react';
import { EditPasskeyNicknameModal as SharedEditPasskeyNicknameModal } from '@gaia-framework/auth-ui';
import { useTheme } from '../../../../hooks/useTheme';

type Props = {
  show: boolean;
  loading: boolean;
  error: string | null;
  currentNickname?: string;
  passkeyLabel: string;
  onClose: () => void;
  onSubmit: (nickname?: string) => Promise<void>;
};

const EditPasskeyNicknameModal: React.FC<Props> = ({ show, loading, error, currentNickname, passkeyLabel, onClose, onSubmit }) => {
  const { theme } = useTheme();

  return (
    <SharedEditPasskeyNicknameModal
      show={show}
      theme={theme}
      loading={loading}
      error={error}
      currentNickname={currentNickname}
      passkeyLabel={passkeyLabel}
      onClose={onClose}
      onSubmit={onSubmit}
    />
  );
};

export default EditPasskeyNicknameModal;