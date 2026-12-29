import type { MicrosoftCapability, MicrosoftIntegrationServiceName, MicrosoftIntegrationAccount } from '@gaia-framework/core-sdk';
import { useServices } from '../../../../../hooks/useServices';
import { useMicrosoftIntegrations } from './useMicrosoftIntegrations';
import WorkspaceIntegrationCard, { type WorkspacePanelDefinition } from './WorkspaceIntegrationCard';

const definition: WorkspacePanelDefinition<MicrosoftCapability, MicrosoftIntegrationServiceName> = {
  provider: 'microsoft',
  label: 'Microsoft',
  description: 'Connect your personal or work/school Microsoft account separately from GAIA sign-in. Choose access and a default account for each service.',
  services: [{ id: 'outlook', label: 'Outlook' }, { id: 'onedrive', label: 'OneDrive' }, { id: 'calendar', label: 'Calendar' }, { id: 'contacts', label: 'Contacts' }],
  permissions: [
    { id: 'contacts.read', name: 'Find contacts', description: 'Look up names and addresses' },
    { id: 'contacts.write', name: 'Create contacts', description: 'Review new contacts before saving. Edit existing contacts in Outlook.' },
    { id: 'outlook.drafts', name: 'Save email drafts', description: 'Keep drafts in your mailbox without sending them' },
    { id: 'outlook.organize', name: 'Organize mail', description: 'Review changes to selected messages' },
    { id: 'onedrive.create', name: 'Create files', description: 'Create files and folders in the GAIA app folder after review' },
    { id: 'onedrive.write', name: 'Organize OneDrive files', description: 'Rename, move or copy supported private files after review' },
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
}: Readonly<{
  authorizationAvailable?: boolean;
  replaceCallbackUrl?: (url: URL) => void;
  onManage?: () => void;
  onAvailability?: (provider: string, visible: boolean) => void;
}>) {
  const { integrationsService } = useServices();
  const actions = useMicrosoftIntegrations(integrationsService, undefined, authorizationAvailable, replaceCallbackUrl);

  return <WorkspaceIntegrationCard<MicrosoftCapability, MicrosoftIntegrationServiceName, MicrosoftIntegrationAccount> definition={definition} actions={actions} onManage={onManage} onAvailability={onAvailability} />;
}
