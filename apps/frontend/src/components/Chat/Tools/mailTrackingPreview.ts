import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import { z } from 'zod';

type Call = PendingRunApproval['gatedToolCalls'][number];
type Preview = { title: string; fields: Record<string, string>; stop?: { id: string; briefing: boolean } };

export function isMailTracking(name: string) {
  return name === 'schedule_mail_briefing' || name === 'track_mail_reply' || name === 'cancel_mail_tracking';
}

function text(value: unknown, max = 200): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);
}

function cancellation(input: Record<string, unknown>): Preview | undefined {
  if (Object.keys(input).length !== 2 || (input.type !== 'briefing' && input.type !== 'followUp')
    || !text(input.id) || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(input.id)) return;

  return { title: 'Stop mail tracking', stop: { id: input.id, briefing: input.type === 'briefing' }, fields: {
    'Stop checking': input.type === 'briefing' ? 'Inbox briefing' : 'Reply follow-up',
    'Schedule ID': input.id,
  } };
}

function briefing(input: Record<string, unknown>, account: string, zone: string): Preview | undefined {
  if (Object.keys(input).length !== 6 || !text(input.localTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.localTime)
    || typeof input.weekdaysOnly !== 'boolean' || (input.lookbackHours !== 12 && input.lookbackHours !== 24)) return;

  return { title: 'Schedule an inbox briefing', fields: {
    Mailbox: account,
    'Check at': input.localTime + ' · ' + zone,
    Repeat: input.weekdaysOnly ? 'Weekdays' : 'Every day',
    'Count unread messages': 'Last ' + input.lookbackHours + ' hours',
  } };
}

const followFields = z.object({
  messageId: z.string().max(512).regex(/^[\w=+@.~!-]+$/).refine(id => id !== '.' && id !== '..'),
  expectedEmail: z.string().email().max(254),
  dueAt: z.string().datetime(),
});

function followUp(input: Record<string, unknown>, account: string, zone: string): Preview | undefined {
  const fields = followFields.safeParse(input);
  if (!fields.success || Object.keys(input).length !== 7 || !text(input.version, 1024)) return;
  const { expectedEmail, dueAt, messageId } = fields.data;

  return { title: 'Track a reply', fields: {
    Mailbox: account,
    'Waiting for': expectedEmail,
    Deadline: new Date(dueAt).toLocaleString(undefined, { timeZone: zone }) + ' · ' + zone,
    'Exact time (UTC)': dueAt,
    'Sent message ID': messageId,
    'Message version': input.version,
  } };
}

// Tracking requests contain only scalar fields. If two representations arrive,
// neither may omit or change any field of the frozen approval.
function matchesDisplay(display: Call['displayArguments'], payload: Record<string, unknown>) {
  if (display === undefined) return true;
  const shown = display?.value;
  if (!shown || typeof shown !== 'object' || Array.isArray(shown)
    || display.redactions?.length !== 0 || display.collapsed?.length !== 0) return false;

  return Object.keys(shown).length === Object.keys(payload).length
    && Object.entries(shown).every(([key, value]) => Object.hasOwn(payload, key) && payload[key] === value);
}

export function mailTrackingPreview(call: Call): Preview | undefined {
  const data = call.requestedPayloadPreview;
  if (!isMailTracking(call.toolName) || !data || typeof data !== 'object' || Array.isArray(data)
    || (call.approvalCategory !== undefined && call.approvalCategory !== 'automation')) return;

  const input = data as Record<string, unknown>;
  if (!matchesDisplay(call.displayArguments, input)) return;
  if (call.toolName === 'cancel_mail_tracking') return cancellation(input);
  if (!text(input.providerAccountId) || !text(input.timeZone)
    || (input.provider !== 'google' && input.provider !== 'microsoft')) return;

  const account = (input.provider === 'google' ? 'Gmail' : 'Outlook') + ' · ' + input.providerAccountId;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: input.timeZone });
    return call.toolName === 'schedule_mail_briefing' ? briefing(input, account, input.timeZone) : followUp(input, account, input.timeZone);
  } catch {
    return undefined;
  }
}
