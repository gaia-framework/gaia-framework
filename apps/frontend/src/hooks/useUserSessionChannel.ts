import { useContext } from 'react';
import { UserSessionChannelContext } from '../contexts/UserSessionChannelContext';
import type { UserSessionChannelContextValue } from '../contexts/UserSessionChannelContext';

export const useUserSessionChannel = (): UserSessionChannelContextValue => {
  const context = useContext(UserSessionChannelContext);

  if (!context) {
    throw new Error('useUserSessionChannel must be used within a UserSessionChannelProvider');
  }

  return context;
};