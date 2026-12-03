import React, { useMemo } from 'react';
import { ForgotPasswordModal as SharedForgotPasswordModal } from '@gaia-framework/auth-ui';
import { AuthService } from '../../services/AuthService';
import { useTheme } from '../../hooks/useTheme';

interface ForgotPasswordModalProps {
  show: boolean;
  handleClose: () => void;
}

const ForgotPasswordModal: React.FC<ForgotPasswordModalProps> = ({ show, handleClose }) => {
  const { theme } = useTheme();
  const authService = useMemo(() => new AuthService(), []);

  return (
    <SharedForgotPasswordModal
      show={show}
      theme={theme}
      authService={authService}
      handleClose={handleClose}
    />
  );
};

export default ForgotPasswordModal;