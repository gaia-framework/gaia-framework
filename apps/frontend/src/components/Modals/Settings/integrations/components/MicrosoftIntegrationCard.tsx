import type { MicrosoftCapability, MicrosoftIntegrationServiceName, MicrosoftIntegrationAccount } from '@gaia-framework/core-sdk';
import { useServices } from '../../../../../hooks/useServices';
import { useMicrosoftIntegrations } from './useMicrosoftIntegrations';
import WorkspaceIntegrationCard, { type WorkspacePanelDefinition } from './WorkspaceIntegrationCard';

const definition: WorkspacePanelDefinition<MicrosoftCapability, MicrosoftIntegrationServiceName> = {
  provider: 'microsoft',
  label: 'Microsoft',
  description: 'Connect your personal or work/school Microsoft account separately from GAIA sign-in. Choose access and a default account for each service.',
  services: [{ id: 'outlook', label: 'Outlook' }, { id: 'onedrive', label: 'OneDrive' }, { id: 'calendar', label: 'Calendar' }],
  permissions: [
    {
      id: 'outlook.read',
      name: 'Read Outlook email',
      description: 'Search and read messages, conversations and attachments'
    },
    { id: 'outlook.send', name: 'Send Outlook email', description: 'Send messages and replies after confirmation' },
    { id: 'onedrive.read', name: 'Read OneDrive', description: 'Browse, search and download accessible files' },
    { id: 'calendar.read', name: 'Read Outlook Calendar', description: 'Find events and check calendar availability' },
    {
      id: 'calendar.write',
      name: 'Manage Outlook Calendar events',
      description: 'Create, update, cancel and respond to events after confirmation'
    },
  ],
};

export default function MicrosoftIntegrationCard({
  authorizationAvailable = true,
  replaceCallbackUrl,
  onManage,
  onAvailability,
}: {
  authorizationAvailable?: boolean;
  replaceCallbackUrl?: (url: URL) => void;
  onManage?: () => void;
  onAvailability?: (provider: string, visible: boolean) => void;
}) {
  const { integrationsService } = useServices();
  const actions = useMicrosoftIntegrations(integrationsService, undefined, authorizationAvailable, replaceCallbackUrl);

  return <WorkspaceIntegrationCard<MicrosoftCapability, MicrosoftIntegrationServiceName, MicrosoftIntegrationAccount> definition={definition} actions={actions} onManage={onManage} onAvailability={onAvailability} />;
}
