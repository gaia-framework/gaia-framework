import { z } from 'zod';
import type { DeskPreparation } from '../../../../../../shared/integrations/DeskPreparation.js';
import type { ContextScope } from '../../../../../domain/models/projects/ContextScope.js';
import type { CalendarIntegrationService } from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';

const names = z.array(z.string().trim().min(1).max(200)).min(1).max(10);
const references = z.array(z.object({
  id: z.uuid(), email: z.email(), version: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()).min(1).max(10);

function requirePersonalAccess(scope?: ContextScope) {
  if (!scope || scope.fresh || scope.mode !== 'default' || scope.projectId !== null)
    throw new Error('Choose guests by address or start an ordinary personal chat.');
}

export async function prepareCalendarContacts(
  args: Record<string, unknown>, userId: string, calendar: CalendarIntegrationService,
  desk?: DeskPreparation, scope?: ContextScope,
) {
  requirePersonalAccess(scope);
  const { privateAttendees, changes, ...base } = args;
  if (!desk?.resolveAttendees || !changes || typeof changes !== 'object' || Array.isArray(changes)
    || 'attendees' in changes || 'attendeeContacts' in base)
    throw new Error('Choose either private contact names or explicit guest addresses.');
  const contacts = await desk.resolveAttendees(userId, names.parse(privateAttendees));
  const attendees = contacts.map(({ email }) => ({ email }));
  if (new Set(attendees.map(row => row.email.toLowerCase())).size !== attendees.length)
    throw new Error('Choose each guest only once.');
  const preview = await calendar.prepareMutation(userId, 'create', { ...base, changes: { ...changes, attendees } });

  // The durable checkpoint binds these references alongside the exact calendar preview.
  // They never become fields on a provider event.
  return { ...preview, attendeeContacts: contacts };
}

export function bindCalendarContacts(
  preview: Record<string, unknown>, userId: string, desk?: DeskPreparation, scope?: ContextScope,
) {
  requirePersonalAccess(scope);
  const { attendeeContacts, ...calendar } = preview;
  const contacts = references.parse(attendeeContacts);
  const { attendees } = z.object({ attendees: z.array(z.object({ email: z.email() })) }).parse(calendar.changes);
  const addresses = new Set(attendees.map(guest => guest.email));
  if (!desk?.verifyAttendees || calendar.operation !== 'create' || attendees.length !== contacts.length
    || contacts.some(person => !addresses.delete(person.email)))
    throw new Error('Review the calendar guest list again.');

  // Never resolve a linked contact while recovering the receipt of an earlier write.
  const verify = desk.verifyAttendees.bind(desk);

  return { calendar, verifyAttendees: () => verify(userId, contacts) };
}
