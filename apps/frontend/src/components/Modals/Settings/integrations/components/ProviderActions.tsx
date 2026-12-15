import React from 'react';
import { Button, Spinner } from 'react-bootstrap';
import { FaLink, FaPlug, FaPlus } from 'react-icons/fa';

type Props = {
  provider: string;
  showInstallApp: boolean;
  showConnect?: boolean;
  showAppAuthorization?: boolean;

  connectLoading: boolean;
  installAppLoading: boolean;
  enableDiscoveryLoading: boolean;

  onConnect: (provider: string) => void;
  onInstallApp: (provider: string) => void;
  onEnableGithubDiscovery: () => void;
};

const ProviderActions: React.FC<Props> = ({
  provider,
  showInstallApp,
  showConnect = true,
  showAppAuthorization = showInstallApp,
  connectLoading,
  installAppLoading,
  enableDiscoveryLoading,
  onConnect,
  onInstallApp,
  onEnableGithubDiscovery,
}) => {
  const both = provider === 'github' && showConnect && showAppAuthorization;
  return (
    <div className="provider-actions">
      {showConnect && (
        <Button
          className="provider-connect-btn"
          size="sm"
          disabled={connectLoading}
          onClick={() => onConnect(provider)}
          aria-label={both ? 'Connect personal account with GitHub OAuth' : `Connect a new ${provider} account`}
        >
          {connectLoading ? (
            <>
              <Spinner size="sm" animation="border" className="me-2" />
              Redirecting…
            </>
          ) : (
            <>
              <FaPlus className="me-2" />
              {both ? 'Connect personal account' : 'Connect account'}
            </>
          )}
        </Button>
      )}

      {showInstallApp && (
        <Button
          className="provider-connect-btn provider-connect-btn--secondary"
          size="sm"
          disabled={installAppLoading}
          onClick={() => onInstallApp(provider)}
          aria-label={`Install ${provider} App`}
        >
          {installAppLoading ? (
            <>
              <Spinner size="sm" animation="border" className="me-2" />
              Redirecting…
            </>
          ) : (
            <>
              <FaPlug className="me-2" />
              Install App
            </>
          )}
        </Button>
      )}

      {provider === 'github' && showAppAuthorization && (
        <Button
          className="provider-connect-btn provider-connect-btn--secondary"
          size="sm"
          disabled={enableDiscoveryLoading}
          onClick={onEnableGithubDiscovery}
          aria-label={both ? 'Authorize GitHub App for existing installations' : 'Authorize GitHub for user-scoped App access'}
        >
          {enableDiscoveryLoading ? (
            <>
              <Spinner size="sm" animation="border" className="me-2" />
              Redirecting…
            </>
          ) : (
            <>
              <FaLink className="me-2" />
              {both ? 'Authorize GitHub App' : 'Authorize GitHub'}
            </>
          )}
        </Button>
      )}
    </div>
  );
};

export default ProviderActions;
