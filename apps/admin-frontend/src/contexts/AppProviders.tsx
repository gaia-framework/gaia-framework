import React from 'react';
import { ServicesProvider } from './ServicesProvider';

interface AppProvidersProps {
  children: React.ReactNode;
}

const AppProviders: React.FC<AppProvidersProps> = ({
  children,
}) => (
  <ServicesProvider>
    {children}
  </ServicesProvider>
);

export default AppProviders;