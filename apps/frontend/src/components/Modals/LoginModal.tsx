import React from 'react';
import { LoginModal as SharedLoginModal } from '@gaia-framework/auth-ui';
import { useTheme } from '../../hooks/useTheme';
import type { SetLoading } from '../../types';

export interface LoginModalProps {
  show: boolean;
  title?: string;
  handleClose: () => void;
  handleLogin: (identifier: string, password: string, setLoading: SetLoading) => void;
}

const LoginModal: React.FC<LoginModalProps> = ({ show, title, handleClose, handleLogin }) => {
  const { theme } = useTheme();

  return (
    <SharedLoginModal
      show={show}
      theme={theme}
      title={title}
      handleClose={handleClose}
      handleLogin={handleLogin}
    />
  );
};

export default LoginModal;
