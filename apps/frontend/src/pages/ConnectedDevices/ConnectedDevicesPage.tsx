import React from 'react';
import ConnectedDevicesSettings from '../../components/Modals/Settings/ConnectedDevicesSettings';
import './ConnectedDevicesPage.css';

const ConnectedDevicesPage: React.FC = () => (
  <main className="connected-devices-page workspace-page-scroll" aria-label="Connected Devices">
    <div className="workspace-page-body">
      <ConnectedDevicesSettings surface="page" />
    </div>
  </main>
);

export default ConnectedDevicesPage;
