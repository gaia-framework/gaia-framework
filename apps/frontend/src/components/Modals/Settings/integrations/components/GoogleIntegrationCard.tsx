import type { GoogleCapability, GoogleIntegrationServiceName, GoogleIntegrationAccount } from '@gaia-framework/core-sdk';
import { useServices } from '../../../../../hooks/useServices';
import { useGoogleIntegrations } from './useGoogleIntegrations';
import WorkspaceIntegrationCard, { type WorkspacePanelDefinition } from './WorkspaceIntegrationCard';

const definition: WorkspacePanelDefinition<GoogleCapability, GoogleIntegrationServiceName> = {
  provider: 'google',
  label: 'Google',
  description: 'Connect Gmail, Google Drive and Calendar separately from your GAIA sign-in. Each service can use a different default account.',
  services: [{ id: 'gmail', label: 'Gmail' }, { id: 'drive', label: 'Drive' }, { id: 'calendar', label: 'Calendar' }, { id: 'contacts', label: 'Contacts' }],
  permissions: [
    { id: 'contacts.read', name: 'Find contacts', description: 'Look up names and addresses' },
    { id: 'contacts.write', name: 'Manage contacts', description: 'Review new contacts and changes before saving' },
    { id: 'gmail.drafts', name: 'Save email drafts', description: 'Keep drafts in your mailbox without sending them' },
    { id: 'gmail.organize', name: 'Organize mail', description: 'Review changes to selected messages' },
    { id: 'drive.create', name: 'Create files', description: 'Create files and folders after review' },
    { id: 'drive.write', name: 'Edit Google Docs and copy files', description: 'Review text changes in supported Google Docs or copy private Drive files accessible to GAIA' },
    { id: 'gmail.read', name: 'Read Gmail', description: 'Search and read Gmail, including attachments' },
    { id: 'gmail.send', name: 'Send Gmail', description: 'Send email after confirmation' },
    { id: 'drive.read', name: 'Read Google Drive', description: 'Search and read accessible Google Drive files' },
    { id: 'calendar.read', name: 'Read Google Calendar', description: 'Find events and check calendar availability' },
    {
      id: 'calendar.write',
      name: 'Manage Google Calendar events',
      description: 'Create, update, cancel and respond to events after confirmation'
    },
  ],
};

export default function GoogleIntegrationCard({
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
  const actions = useGoogleIntegrations(integrationsService, undefined, authorizationAvailable, replaceCallbackUrl);

  return <WorkspaceIntegrationCard<GoogleCapability, GoogleIntegrationServiceName, GoogleIntegrationAccount> definition={definition} actions={actions} onManage={onManage} onAvailability={onAvailability} />;
}
