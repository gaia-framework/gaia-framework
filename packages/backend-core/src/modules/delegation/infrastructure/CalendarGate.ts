import { z } from 'zod';
import { appointmentReference } from '../application/AppointmentAudit.js';
import type { Scope } from '../domain/Assignment.js';

const instant = z.iso.datetime({ offset: true });

// Restrict this adapter to the owner-authorized read operation. InsightService.get
// recollects the current calendar occurrence and rejects stale, revoked or hidden rows.
interface MeetingReader {
  get(owner: string, id: string): Promise<unknown>;
}

const meeting = z.object({
  id: z.uuid(),
  revision: z.int().positive(),
  kind: z.literal('meeting'),
  state: z.literal('active'),
  classification: z.literal('verified'),
  historical: z.literal(false).optional(),
  projectId: z.null(),
  assistantId: z.null(),
  verifiedAt: instant,
  expiresAt: instant,
  evidence: z.array(z.object({ source: z.string() })),
});

/** Check the pinned occurrence before continuing. Only a matching, future event
 * is evidence. An unavailable or moved event must block dependent actions. */
export async function calendarGate(
  insights: MeetingReader,
  owner: string,
  scope: Scope,
  label: string,
  now = Date.now(),
): Promise<{ done: boolean; detail: string } | undefined> {
  const target = appointmentReference(label);
  if (!target || scope.projectId || scope.assistantId || target.starts <= now) return undefined;
  const result = meeting.safeParse(await insights.get(owner, target.id).catch(() => undefined));
  if (!result.success) return undefined;

  const current = result.data;
  if (current.id !== target.id || current.revision < target.revision) return undefined;
  if (Math.abs(Date.parse(current.verifiedAt) - now) > 60_000) return undefined;
  if (!current.evidence.some(({ source }) => source.startsWith('calendar:') && source.length > 9)) {
    return undefined;
  }
  const starts = Date.parse(current.expiresAt);
  if (!(starts > now)) return undefined;
  if (starts !== target.starts)
    return { done: false, detail: 'The appointment time changed. Review the plan.' };
  if (current.revision !== target.revision) return undefined;
  // Never copy invitation text, attendee addresses or provider metadata into a plan.
  return { done: true, detail: 'Calendar occurrence verified for ' + current.expiresAt + '.' };
}
