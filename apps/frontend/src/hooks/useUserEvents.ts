import { useContext } from 'react';
import { UserEventsContext } from '../contexts/UserEventsContext';
import type { UserEventsContextValue } from '../contexts/UserEventsContext';

export const useUserEvents = (): UserEventsContextValue => {
  const context = useContext(UserEventsContext);

  if (!context) {
    throw new Error('useUserEvents must be used within a UserEventsProvider');
  }

  return context;
};