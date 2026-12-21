export type CalendarProvider = 'google' | 'microsoft';
export type CalendarReadOperation = 'calendars' | 'events' | 'event' | 'availability';
export type CalendarMutation = 'create' | 'update' | 'cancel' | 'respond';
export type CalendarOccurrenceScope = 'occurrence' | 'series';

export interface CalendarSummary {
  id: string;
  name: string;
  timeZone?: string;
  primary: boolean;
  canWrite: boolean;
}

export interface CalendarEventTime {
  date?: string;
  dateTime?: string;
  timeZone?: string;
  /** Provider's original timezone label, for display only; dateTime/timeZone define the instant. */
  originalTimeZone?: string;
}

export interface CalendarEvent {
  id: string;
  calendarId: string;
  version: string;
  title: string;
  description?: string;
  location?: string;
  start: CalendarEventTime;
  end: CalendarEventTime;
  attendees: {
    /** Empty when the provider identifies the guest without disclosing a mailbox. */
    email: string;
    profileId?: string;
    displayName?: string;
    response?: string;
    self?: boolean;
    organizer?: boolean;
  }[];
  organizer?: { self: boolean };
  /** Provider fields were missing or malformed. */
  incomplete?: true;
  /** Fields clipped by the bounded read response; this event cannot be a complete mutation preview. */
  truncatedFields?: ('title' | 'description' | 'location' | 'attendees')[];
  recurrence?: string[];
  recurringEventId?: string;
  status?: string;
  onlineMeeting?: Record<string, unknown>;
  reminders?: Record<string, unknown>;
  url?: string;
}

export interface CalendarMutationPreview {
  provider: CalendarProvider;
  providerAccountId: string;
  accountEmail: string;
  calendarId: string;
  calendarName: string;
  operation: CalendarMutation;
  occurrenceScope?: CalendarOccurrenceScope;
  eventId?: string;
  expectedVersion?: string;
  sendUpdates: 'all' | 'externalOnly' | 'none';
  before?: CalendarEvent;
  changes: Record<string, unknown>;
  digest: string;
}

/** Authority supplied by durable Run orchestration, never accepted from model arguments. */
export interface ExternalOperationContext {
  operationKey: string;
  approvedDigest?: string;
  abortSignal?: AbortSignal;
  authorizeDispatch?: () => Promise<void>;
}

export interface CalendarMutationContext extends ExternalOperationContext {
  /** Only for a new write. Check linked guests outside provider leases, then recheck local versions before sending. */
  verifyAttendees?: () => Promise<void | (() => Promise<void>)>;
}

export interface CalendarIntegrationService {
  availableCapabilities(userId: string): Promise<string[]>;
  prepareRead(userId: string, operation: CalendarReadOperation, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  read(userId: string, operation: CalendarReadOperation, args: Record<string, unknown>, abortSignal?: AbortSignal): Promise<Record<string, unknown>>;
  prepareMutation(userId: string, operation: CalendarMutation, args: Record<string, unknown>): Promise<CalendarMutationPreview>;
  executeMutation(userId: string, preview: CalendarMutationPreview, context: CalendarMutationContext): Promise<Record<string, unknown>>;
  setPreferredCalendar(userId: string, providerAccountId: string, calendarId: string): Promise<void>;
}
