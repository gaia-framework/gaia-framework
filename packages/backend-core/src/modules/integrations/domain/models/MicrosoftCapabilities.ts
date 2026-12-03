import {
  MICROSOFT_CAPABILITIES,
  type MicrosoftCapability,
} from '../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';

export const MICROSOFT_SCOPE_BY_CAPABILITY: Record<MicrosoftCapability, string> = {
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
      (capability === 'calendar.read' && normalized.includes('calendars.readwrite')),
  );
}
