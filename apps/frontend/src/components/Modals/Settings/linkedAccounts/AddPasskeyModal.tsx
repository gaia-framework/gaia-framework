import React from 'react';
import { AddPasskeyModal as SharedAddPasskeyModal } from '@gaia-framework/auth-ui';
import { useTheme } from '../../../../hooks/useTheme';

type Props = {
  show: boolean;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (nickname?: string) => Promise<void>;
};

const AddPasskeyModal: React.FC<Props> = ({ show, loading, error, onClose, onSubmit }) => {
  const { theme } = useTheme();

  return (
    <SharedAddPasskeyModal show={show} theme={theme} loading={loading} error={error} onClose={onClose} onSubmit={onSubmit} />
  );
};

export default AddPasskeyModal;
