import {
  MICROSOFT_CAPABILITIES,
  type MicrosoftCapability,
} from '../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';

export const MICROSOFT_SCOPE_BY_CAPABILITY: Record<MicrosoftCapability, string> = {
  'contacts.read': 'Contacts.Read',
  'contacts.write': 'Contacts.ReadWrite',
  'outlook.drafts': 'Mail.ReadWrite',
  'outlook.organize': 'Mail.ReadWrite',
  'onedrive.create': 'Files.ReadWrite.AppFolder',
  'onedrive.write': 'Files.ReadWrite',
  'outlook.read': 'Mail.Read',
  'outlook.send': 'Mail.Send',
  'onedrive.read': 'Files.Read',
  'calendar.read': 'Calendars.Read',
  'calendar.write': 'Calendars.ReadWrite',
};

export function microsoftCapabilities(value: unknown): MicrosoftCapability[] {
  return MICROSOFT_CAPABILITIES.filter(
    (capability) => Array.isArray(value) && value.includes(capability),
  );
}

export function microsoftGrantedCapabilities(scopes: string[]): MicrosoftCapability[] {
  const normalized = scopes.map((scope) =>
    scope.replace(/^https:\/\/graph.microsoft.com\//i, '').toLowerCase(),
  );

  return MICROSOFT_CAPABILITIES.filter(
    (capability) =>
      normalized.includes(MICROSOFT_SCOPE_BY_CAPABILITY[capability].toLowerCase()) ||
      (capability === 'outlook.read' && normalized.includes('mail.readwrite')) ||
      (capability === 'contacts.read' && normalized.includes('contacts.readwrite')) ||
      (capability === 'onedrive.read' && normalized.includes('files.readwrite')) ||
      (capability === 'calendar.read' && normalized.includes('calendars.readwrite')),
  );
}
