import { isCompleteCalendarPreview } from './calendarPreviewPolicy';

const operationLabels: Record<string, string> = {
  create: 'Create event', update: 'Update event', cancel: 'Cancel event', respond: 'Respond to invitation',
};

const notificationLabels: Record<string, string> = {
  all: 'Notify affected attendees',
  externalOnly: 'Notify external attendees',
  none: 'No attendee notification requested',
};

const fieldLabels: Record<string, string> = {
  providerAccountId: 'Provider account ID', calendarId: 'Calendar ID', eventId: 'Event ID',
};

function formatEventTime(content: unknown, isEnd: boolean): string | undefined {
  if (!content || typeof content !== 'object' || Array.isArray(content)) return undefined;

  const time = content as Record<string, unknown>;
  const originalZone = typeof time.originalTimeZone === 'string'
    ? `\nOriginal provider time zone: ${time.originalTimeZone}` : '';

  if (typeof time.date === 'string') {
    return `${readableDate(time.date)} — all day${isEnd ? ' (exclusive end; this date is not included)' : ''}\nExact date: ${time.date}${originalZone}`;
  }
  if (typeof time.dateTime !== 'string') return undefined;

  const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:\d{2})$/u.exec(time.dateTime);
  if (!parts) return undefined;

  const offset = parts[3] === 'Z' ? '+00:00' : parts[3];
  const zone = typeof time.timeZone === 'string' ? `; ${time.timeZone}` : '';

  return `${readableDate(parts[1])} at ${parts[2]} (UTC${offset}${zone})\nExact timestamp: ${time.dateTime}${originalZone}`;
}

function readableDate(date: string): string {
  return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${date}T00:00:00Z`));
}

function fieldContent(key: string, content: unknown): string {
  const time = (key === 'start' || key === 'end') ? formatEventTime(content, key === 'end') : undefined;

  return time ?? (typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

function EventFields({ value }: Readonly<{ value: Record<string, unknown> }>) {
  return (
    <dl className="calendar-approval-fields">
      {Object.entries(value).filter(([, content]) => content !== undefined).map(([key, content]) => (
        <div key={key}>
          <dt>{fieldLabels[key] ?? key.replace(/([A-Z])/gu, ' $1').replace(/^./u, first => first.toUpperCase())}</dt>
          <dd style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{fieldContent(key, content)}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function CalendarMutationPreview({ value, toolName }: Readonly<{ value: unknown; toolName?: string }>) {
  if (!isCompleteCalendarPreview(value, toolName)) {
    return <p role="alert">The calendar preview is unavailable. Reject this request and prepare the event again.</p>;
  }

  const details = {
    provider: value.provider === 'google' ? 'Google Calendar' : 'Outlook Calendar',
    account: value.accountEmail,
    providerAccountId: value.providerAccountId,
    calendar: value.calendarName,
    calendarId: value.calendarId,
    action: value.operation === 'cancel'
      ? ((value.before as Record<string, unknown>).attendees as unknown[]).length ? 'Cancel meeting' : 'Delete appointment'
      : operationLabels[String(value.operation)],
    ...(value.eventId ? { eventId: value.eventId } : {}),
    ...(value.occurrenceScope ? { appliesTo: value.occurrenceScope === 'series' ? 'Entire recurring series' : 'This occurrence only' } : {}),
    notifications: notificationLabels[String(value.sendUpdates)],
  };

  return (
    <section className="approval-message__arguments" aria-label="Calendar change to approve">
      <p>Confirm this exact calendar change. Changes to the event, account or calendar require a new approval.</p>
      <EventFields value={details} />
      {value.before !== undefined && <><h6>Current event</h6><EventFields value={value.before as Record<string, unknown>} /></>}
      <h6>{value.operation === 'create' ? 'New event' : 'Requested changes'}</h6>
      <EventFields value={value.changes as Record<string, unknown>} />
    </section>
  );
}
