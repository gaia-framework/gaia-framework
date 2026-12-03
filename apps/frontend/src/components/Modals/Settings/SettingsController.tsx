import React, { lazy, Suspense } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  buildSettingsHash,
  getSettingsTabFromHash,
  type SettingsTabKey,
} from './settingsRoute';

import { integrationDetailProvider, integrationPath } from './integrations/navigation';

const SettingsModal = lazy(() => import('./SettingsModal'));

const SettingsController: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const activeSettingsTab = getSettingsTabFromHash(location.hash);

  const updateSettingsHash = (tabKey: SettingsTabKey | null) => {
    const nextHash = tabKey ? buildSettingsHash(tabKey) : '';
    const currentHash = location.hash;

    if (nextHash === currentHash) {
      return;
    }

    navigate({
      pathname: location.pathname,
      search: location.search,
      hash: nextHash,
    });
  };

  // Existing bookmarks and approved OAuth return addresses still use the Settings fragment.
  if (activeSettingsTab === 'integrations') {
    const provider = integrationDetailProvider(location.hash, location.search);
    return <Navigate replace to={{ pathname: integrationPath(provider), search: location.search }} />;
  }

  if (activeSettingsTab === null) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <SettingsModal
        show
        activeKey={activeSettingsTab}
        onSelect={(tabKey) => updateSettingsHash(tabKey)}
        handleClose={() => updateSettingsHash(null)}
      />
    </Suspense>
  );
};

export default SettingsController;
