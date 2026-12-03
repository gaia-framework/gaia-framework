import { useContext } from 'react';
import { RunActivityContext } from '../contexts/RunActivityContext';

export const useRunActivity = () => {
  const context = useContext(RunActivityContext);

  if (!context) {
    throw new Error('useRunActivity must be used within a RunActivityProvider');
  }

  return context;
};