import React from 'react';
import AppProviders from '../../contexts/AppProviders';
import { ComposerDraftProvider } from '../../contexts/ComposerDrafts';
import { useAuth } from '../../hooks/useAuth';
import HomePage from './HomePage';

const AppShell: React.FC = () => {
  const { currentUser } = useAuth();
  return (
    <AppProviders>
      <ComposerDraftProvider key={currentUser?.id}>
        <HomePage />
      </ComposerDraftProvider>
    </AppProviders>
  );
};

export default AppShell;