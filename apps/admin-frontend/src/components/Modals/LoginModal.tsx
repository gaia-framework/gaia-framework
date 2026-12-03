import React from 'react';
import { LoginModal as SharedLoginModal } from '@gaia-framework/auth-ui';
import type { SetLoading } from '../../types';
import { useTheme } from '../../hooks/useTheme';

export interface LoginModalProps {
  show: boolean;
  handleClose: () => void;
  handleLogin: (identifier: string, password: string, setLoading: SetLoading) => void;
}

const LoginModal: React.FC<LoginModalProps> = ({ show, handleClose, handleLogin }) => {
  const { theme } = useTheme();

  return (
    <SharedLoginModal
      show={show}
      theme={theme}
      handleClose={handleClose}
      handleLogin={handleLogin}
    />
  );
};

export default LoginModal;