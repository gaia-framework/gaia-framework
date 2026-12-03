import React from 'react';
import { LoginTotpChallengeModal as SharedLoginTotpChallengeModal } from '@gaia-framework/auth-ui';
import { useTheme } from '../../hooks/useTheme';
import './LoginTotpChallengeModal.css';

interface LoginTotpChallengeModalProps {
  show: boolean;
  backupCodesRemaining?: number;
  code: string;
  loading: boolean;
  error: string | null;
  onCodeChange: (value: string) => void;
  onSubmit: () => void | Promise<void>;
  onCancel?: () => void | Promise<void>;
}

const LoginTotpChallengeModal: React.FC<LoginTotpChallengeModalProps> = ({
  show,
  backupCodesRemaining,
  code,
  loading,
  error,
  onCodeChange,
  onSubmit,
  onCancel,
}) => {
  const { theme } = useTheme();

  return (
    <SharedLoginTotpChallengeModal
      show={show}
      theme={theme}
      backupCodesRemaining={backupCodesRemaining}
      code={code}
      loading={loading}
      error={error}
      onCodeChange={onCodeChange}
      onSubmit={onSubmit}
      onCancel={onCancel}
    />
  );
};

export default LoginTotpChallengeModal;