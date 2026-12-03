import React from 'react';
import { AddEmailSignInMethodModal as SharedAddEmailSignInMethodModal } from '@gaia-framework/auth-ui';
import { useTheme } from '../../../../hooks/useTheme';

type Props = {
  show: boolean;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (email: string, password: string) => Promise<void>;
};

const AddEmailSignInMethodModal: React.FC<Props> = ({ show, loading, error, onClose, onSubmit }) => {
  const { theme } = useTheme();

  return (
    <SharedAddEmailSignInMethodModal show={show} theme={theme} loading={loading} error={error} onClose={onClose} onSubmit={onSubmit} />
  );
};

export default AddEmailSignInMethodModal;