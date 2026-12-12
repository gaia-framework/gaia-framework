import AuthProgress from './AuthProgress';
import React from 'react';
import { config } from '../../config/config';

const CliAuthorizePage: React.FC = () => {
  React.useEffect(() => {
    window.location.replace(`${config.apiBaseUrl}${config.apiBasePath}/oauth/authorize${window.location.search}`);
  }, []);
  return <AuthProgress label="Opening authorization…" />;
};

export default CliAuthorizePage;
