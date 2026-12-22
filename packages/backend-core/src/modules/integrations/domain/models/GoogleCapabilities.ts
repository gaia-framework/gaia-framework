import { GOOGLE_CAPABILITIES, type GoogleCapability } from '../../../../shared/integrations/google/GoogleIntegrationService.js';

export const GOOGLE_SCOPE_BY_CAPABILITY: Record<GoogleCapability, string> = {
  'contacts.read': 'https://www.googleapis.com/auth/contacts.readonly',
  'contacts.write': 'https://www.googleapis.com/auth/contacts',
  'gmail.drafts': 'https://www.googleapis.com/auth/gmail.compose',
  'gmail.organize': 'https://www.googleapis.com/auth/gmail.modify',
  'drive.create': 'https://www.googleapis.com/auth/drive.file',
  'drive.write': 'https://www.googleapis.com/auth/drive.file',
  'gmail.read': 'https://www.googleapis.com/auth/gmail.readonly',
  'gmail.send': 'https://www.googleapis.com/auth/gmail.send',
  'drive.read': 'https://www.googleapis.com/auth/drive.readonly',
  'calendar.read': 'https://www.googleapis.com/auth/calendar.events.readonly',
  'calendar.write': 'https://www.googleapis.com/auth/calendar.events',
};

export function googleGrantedCapabilities(scopes: readonly string[] = []): GoogleCapability[] {
  return GOOGLE_CAPABILITIES.filter(capability => grantedCapability(capability, scopes));
}

const calendarListScope = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly';
const freeBusyScope = 'https://www.googleapis.com/auth/calendar.events.freebusy';

export function googleScopesForCapabilities(capabilities: readonly GoogleCapability[]): string[] {
  const scopes = new Set(capabilities.flatMap(capability => {
    if (capability === 'calendar.read') return [calendarListScope, GOOGLE_SCOPE_BY_CAPABILITY[capability], freeBusyScope];
    if (capability === 'calendar.write') return [calendarListScope, GOOGLE_SCOPE_BY_CAPABILITY[capability]];

    return [GOOGLE_SCOPE_BY_CAPABILITY[capability]];
  }));

  if (scopes.has(GOOGLE_SCOPE_BY_CAPABILITY['calendar.write']))
    scopes.delete(GOOGLE_SCOPE_BY_CAPABILITY['calendar.read']);

  return [...scopes];
}

function grantedCapability(capability: GoogleCapability, scopes: readonly string[]): boolean {
  if (capability === 'calendar.read') {
    if (scopes.includes('https://www.googleapis.com/auth/calendar.readonly')) return true;

    return scopes.includes(calendarListScope) && scopes.includes(freeBusyScope)
      && (scopes.includes(GOOGLE_SCOPE_BY_CAPABILITY['calendar.read']) || scopes.includes(GOOGLE_SCOPE_BY_CAPABILITY['calendar.write']));
  }
  if (capability === 'calendar.write')
    return scopes.includes(calendarListScope) && scopes.includes(GOOGLE_SCOPE_BY_CAPABILITY[capability]);

  if (capability === 'contacts.read' && scopes.includes(GOOGLE_SCOPE_BY_CAPABILITY['contacts.write'])) return true;
  if (capability === 'gmail.read' && scopes.includes(GOOGLE_SCOPE_BY_CAPABILITY['gmail.organize'])) return true;
  return scopes.includes(GOOGLE_SCOPE_BY_CAPABILITY[capability]);
}

export function googleEnabledCapabilities(value: unknown): GoogleCapability[] {
  return Array.isArray(value) ? GOOGLE_CAPABILITIES.filter(capability => value.includes(capability)) : [];
}
