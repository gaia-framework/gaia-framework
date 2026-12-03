import React from 'react';
import { config } from '../../config/config';

const CliAuthorizePage: React.FC = () => {
  React.useEffect(() => {
    window.location.replace(`${config.apiBaseUrl}${config.apiBasePath}/oauth/authorize${window.location.search}`);
  }, []);
  return <div style={{ backgroundColor: '#181818', minHeight: '100vh' }} />;
};

export default CliAuthorizePage;
