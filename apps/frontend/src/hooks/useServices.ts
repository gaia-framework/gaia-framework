import { useContext } from 'react';
import { ServicesContext } from '../contexts/ServicesContext';
import type { ServicesContextValue } from '../contexts/ServicesContext';

export const useServices = (): ServicesContextValue => {
  const context = useContext(ServicesContext);
  if (!context) {
    throw new Error('useServices must be used within a ServicesProvider');
  }
  return context;
};
