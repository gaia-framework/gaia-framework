import { useMemo } from 'react';
import type { MicrosoftCapability, MicrosoftIntegrationServiceName, MicrosoftIntegrationAccount } from '@gaia-framework/core-sdk';
import type { IntegrationsService } from '../../../../../services/IntegrationsService';
import { useWorkspaceIntegrations } from './useWorkspaceIntegrations';

export const microsoftTransactionKey = 'gaia.microsoft.integration.transaction';
type MicrosoftService = Pick<IntegrationsService, 'listMicrosoftAccounts' | 'getMicrosoftTransaction' | 'startMicrosoftConnection' | 'setMicrosoftCapabilities' | 'setMicrosoftDefault' | 'disconnectMicrosoftAccount'>;
const options = {
  provider: 'microsoft' as const,
  label: 'Microsoft',
  storageKey: microsoftTransactionKey,
  services: ['outlook', 'onedrive', 'calendar', 'contacts'] as const
};

export function useMicrosoftIntegrations(
  service: MicrosoftService,
  navigate?: (url: string) => void,
  authorizationAvailable = true,
  replaceCallbackUrl?: (url: URL) => void
) {
  const adapter = useMemo(() => ({
    list: () => service.listMicrosoftAccounts(),
    transaction: service.getMicrosoftTransaction.bind(service),
    start: service.startMicrosoftConnection.bind(service),
    save: service.setMicrosoftCapabilities.bind(service),
    setDefault: service.setMicrosoftDefault.bind(service),
    disconnect: service.disconnectMicrosoftAccount.bind(service),
  }), [service]);

  return useWorkspaceIntegrations<MicrosoftCapability, MicrosoftIntegrationServiceName, MicrosoftIntegrationAccount>(
    adapter,
    options,
    navigate,
    authorizationAvailable,
    replaceCallbackUrl
  );
}
