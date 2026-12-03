import React from 'react';
import { config } from '../../config/config';

const CliAuthorizePage: React.FC = () => {
  React.useEffect(() => {
    window.location.replace(`${config.apiBaseUrl}${config.apiBasePath}/oauth/authorize${window.location.search}`);
  }, []);
  return <div className="admin-route-loading" role="status">Loading GAIA Admin…</div>;
};

export default CliAuthorizePage;
