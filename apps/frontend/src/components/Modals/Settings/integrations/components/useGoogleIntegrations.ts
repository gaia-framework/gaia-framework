import { useMemo } from 'react';
import type { GoogleCapability, GoogleIntegrationServiceName, GoogleIntegrationAccount } from '@gaia-framework/core-sdk';
import type { IntegrationsService } from '../../../../../services/IntegrationsService';
import { useWorkspaceIntegrations } from './useWorkspaceIntegrations';

export const googleTransactionKey = 'gaia.google.integration.transaction';
type GoogleService = Pick<IntegrationsService, 'listGoogleAccounts' | 'getGoogleTransaction' | 'startGoogleConnection' | 'setGoogleCapabilities' | 'setGoogleDefault' | 'disconnectGoogleAccount'>;
const options = {
  provider: 'google' as const,
  label: 'Google',
  storageKey: googleTransactionKey,
  services: ['gmail', 'drive', 'calendar', 'contacts'] as const
};

export function useGoogleIntegrations(
  service: GoogleService,
  navigate?: (url: string) => void,
  authorizationAvailable = true,
  replaceCallbackUrl?: (url: URL) => void
) {
  const adapter = useMemo(() => ({
    list: () => service.listGoogleAccounts(),
    transaction: service.getGoogleTransaction.bind(service),
    start: service.startGoogleConnection.bind(service),
    save: service.setGoogleCapabilities.bind(service),
    setDefault: service.setGoogleDefault.bind(service),
    disconnect: service.disconnectGoogleAccount.bind(service),
  }), [service]);

  return useWorkspaceIntegrations<GoogleCapability, GoogleIntegrationServiceName, GoogleIntegrationAccount>(
    adapter,
    options,
    navigate,
    authorizationAvailable,
    replaceCallbackUrl
  );
}
