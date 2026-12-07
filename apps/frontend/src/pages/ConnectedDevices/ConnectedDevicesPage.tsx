import React from 'react';
import { useSearchParams } from 'react-router-dom';
import ConnectedDevicesSettings from '../../components/Modals/Settings/ConnectedDevicesSettings';
import './ConnectedDevicesPage.css';

const ConnectedDevicesPage: React.FC = () => {
  const [params] = useSearchParams();

  return (
    <main className="connected-devices-page workspace-page-scroll" aria-label="Connected Devices">
      <div className="workspace-page-body">
        <ConnectedDevicesSettings surface="page" initialRuleId={params.get('editRule')} />
      </div>
    </main>
  );
};

export default ConnectedDevicesPage;
