import { inject, injectable } from 'inversify';
import { z } from 'zod';
import type { OAuthToken } from '../../../../../../shared/domain/models/OAuthToken.js';
import type {
  CalendarIntegrationService,
  CalendarMutation,
  CalendarMutationPreview,
  CalendarReadOperation,
  CalendarSummary,
  CalendarMutationContext
} from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import type { ExternalOperationRepository } from '../../../../domain/ports/repositories/ExternalOperationRepository.js';
import type { GoogleWorkspaceGateway } from '../../../ports/providers/GoogleWorkspaceGateway.js';
import { IntegrationTypes } from '../../../../infrastructure/di/types.js';
import { ApprovedExternalOperationService } from '../../ApprovedExternalOperationService.js';
import { GoogleIntegrationAppService } from '../GoogleIntegrationAppService.js';
import { externalOperationDigest } from '../../ExternalOperationDigest.js';
import {
  boundedWindow,
  calendarEvent,
  calendarId,
  invalid,
  mutationChanges,
  validateEventRange,
  validateMutationScope,
  validateOccurrence,
  assertGoogleMutationEvent,
  validateGoogleRecurringTimes,
  googleNativeChanges,
  assertGoogleEventTimes,
  googleEventTime
} from './GoogleCalendarContent.js';
import { object, text } from '../GoogleWorkspaceContent.js';
import { calendarPage, partialCalendarData, providerId, unknownAvailability } from '../../calendar/CalendarProviderData.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';

@injectable()
export class GoogleCalendarService implements CalendarIntegrationService {
  constructor(
    @inject(IntegrationTypes.GoogleIntegrationAppService) private readonly accounts: GoogleIntegrationAppService,
    @inject(IntegrationTypes.GoogleWorkspaceGateway) private readonly gateway: GoogleWorkspaceGateway,
    @inject(IntegrationTypes.ExternalOperationRepository) private readonly repository: ExternalOperationRepository,
    @inject(IntegrationTypes.ApprovedExternalOperationService) private readonly approved: ApprovedExternalOperationService,
  ) {}

  availableCapabilities(userId: string): Promise<string[]> {
    return this.accounts.availableCapabilities(userId);
  }

  async prepareRead(
    userId: string,
    operation: CalendarReadOperation,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const credential = await this.accounts.authorizedCredential(userId, 'calendar.read', optionalId(args.providerAccountId));
    const providerAccountId = credential.providerAccountId;
    const selected = operation === 'calendars' ? undefined
      : await this.selectedCalendar(userId, providerAccountId, args.calendarId);

    return { ...args, providerAccountId, ...(selected === undefined ? {} : { calendarId: selected }) };
  }

  async read(
    userId: string,
    operation: CalendarReadOperation,
    args: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const credential = await this.accounts.authorizedCredential(userId, 'calendar.read', optionalId(args.providerAccountId));

    const accountId = credential.providerAccountId;

    const selected = await this.selectedCalendar(userId, accountId, args.calendarId);
    if (operation === 'calendars') return this.calendars(userId, accountId, credential, args.pageToken);

    if (operation === 'event') {
      const raw = await this.accounts.withAuthorization(credential, token =>
        this.gateway.calendar(token, 'GET', eventPath(selected, calendarId.parse(args.eventId)), { timeZone: 'UTC' }));

      const event = calendarEvent(raw, selected);
      if (event.id !== args.eventId) throw new AppError(502, 'Google did not return the requested event.');
      return { provider: 'google', event, providerAccountId: accountId, ...(event.incomplete ? partialCalendarData : {}) };
    }

    const window = boundedWindow(args);

    if (operation === 'availability') {
      const result = await this.accounts.withAuthorization(credential, token =>
        this.gateway.calendar(token, 'POST', '/freeBusy', {}, { ...window, items: [{ id: selected }] }));

      return {
        provider: 'google',
        providerAccountId: accountId,
        calendarId: selected,
        ...window,
        availability: availability(result, selected)
      };
    }

    const query = {
      ...window,
      timeZone: 'UTC',
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: String(z.number().int().min(1).max(50).default(10).parse(args.maxResults)),
      ...(args.query ? { q: z.string().max(500).parse(args.query) } : {}),
      ...(args.pageToken ? { pageToken: z.string().max(2048).parse(args.pageToken) } : {}),
    };

    const result = await this.accounts.withAuthorization(credential, token =>
      this.gateway.calendar(token, 'GET', eventPath(selected), query));

    const { records: events, ...quality } = calendarPage(result.items, 50, event => calendarEvent(event, selected));
    return {
      provider: 'google',
      providerAccountId: accountId,
      calendarId: selected,
      events, ...quality,
      nextPageToken: result.nextPageToken
    };
  }

  private async calendars(
    userId: string,
    accountId: string,
    credential: OAuthToken,
    pageToken: unknown
  ): Promise<Record<string, unknown>> {
    const result = await this.accounts.withAuthorization(credential, token =>
      this.gateway.calendar(token, 'GET', '/users/me/calendarList', {
        maxResults: '50', ...(pageToken ? { pageToken: z.string().max(2048).parse(pageToken) } : {}),
      }));

    const { records: calendars, ...quality } = calendarPage<CalendarSummary>(result.items, 50, item => ({
      id: providerId(item.id) ?? '',
      name: text(item.summary, 1024) ?? '',
      timeZone: typeof item.timeZone === 'string' ? item.timeZone : undefined,
      primary: item.primary === true,
      canWrite: item.accessRole === 'owner' || item.accessRole === 'writer',
    }));

    return {
      provider: 'google',
      providerAccountId: accountId,
      calendars, ...quality,
      preferredCalendarId: await this.repository.preferredCalendar(userId, 'google', accountId),
      nextPageToken: result.nextPageToken
    };
  }

  async setPreferredCalendar(userId: string, providerAccountId: string, selected: string): Promise<void> {
    const { credential, capability } = await this.settingsCredential(userId, providerAccountId);
    await this.accounts.withAuthorization(credential, token =>
      this.gateway.calendar(token, 'GET', `/users/me/calendarList/${encodeURIComponent(calendarId.parse(selected))}`));
    await this.accounts.authorizedCredential(userId, capability, providerAccountId);
    await this.repository.setPreferredCalendar(userId, 'google', providerAccountId, selected);
  }

  async listForSettings(
    userId: string,
    providerAccountId: string,
    pageToken?: unknown
  ): Promise<Record<string, unknown>> {
    const { credential } = await this.settingsCredential(userId, providerAccountId);

    return this.calendars(userId, providerAccountId, credential, pageToken);
  }

  private async settingsCredential(userId: string, providerAccountId: string) {
    try {
      return {
        capability: 'calendar.read' as const,
        credential: await this.accounts.authorizedCredential(userId, 'calendar.read', providerAccountId)
      };
    } catch (error) {
      if (!(error instanceof AppError) || error.statusCode !== 403) throw error;

      return {
        capability: 'calendar.write' as const,
        credential: await this.accounts.authorizedCredential(userId, 'calendar.write', providerAccountId)
      };
    }
  }

  async prepareMutation(
    userId: string,
    operation: CalendarMutation,
    args: Record<string, unknown>
  ): Promise<CalendarMutationPreview> {
    const providerAccountId = calendarId.parse(args.providerAccountId);

    const credential = await this.accounts.authorizedCredential(userId, 'calendar.write', providerAccountId);
    const selected = await this.selectedCalendar(userId, providerAccountId, args.calendarId);
    const calendar = await this.accounts.withAuthorization(credential, token =>
      this.gateway.calendar(token, 'GET', `/users/me/calendarList/${encodeURIComponent(selected)}`));
    if (calendar.accessRole !== 'writer' && calendar.accessRole !== 'owner') throw invalid('Choose a writable calendar.');

    const changes = mutationChanges(operation, args.changes);
    if (changes.isReminderOn !== undefined || changes.reminderMinutesBeforeStart !== undefined)
      throw invalid('Use Google reminders instead of Microsoft reminder fields.');

    const eventId = operation === 'create' ? undefined : calendarId.parse(args.eventId);

    const raw = eventId ? await this.accounts.withAuthorization(credential, token =>
      this.gateway.calendar(token, 'GET', eventPath(selected, eventId), { timeZone: 'UTC' })) : undefined;

    const before = raw ? calendarEvent(raw, selected) : undefined;
    assertGoogleMutationEvent(before, eventId, operation, changes);

    if (operation === 'cancel' && before?.attendees.length && before.organizer?.self !== true) {
      throw new AppError(
        400,
        'Only the organizer can cancel this meeting. Use respond with declined to decline this invitation.',
        { code: 'calendar_cancel_requires_organizer' }
      );
    }

    const occurrenceScope = z.enum(['occurrence', 'series']).optional().parse(args.occurrenceScope);
    validateMutationScope(operation, occurrenceScope, changes);

    if (raw) validateOccurrence(raw, occurrenceScope);

    if (operation === 'create' || operation === 'update') validateEventRange({ ...raw, ...changes });

    validateGoogleRecurringTimes(changes, before);
    if (operation === 'respond' && array(raw?.attendees).filter(attendee => attendee.self === true).length !== 1)
      throw invalid('Google must identify exactly one attendee for this account to respond.');
    // Checkpoint hashes must describe the same JSON before and after durable storage.
    const preview = JSON.parse(JSON.stringify({
      provider: 'google' as const,
      providerAccountId,
      accountEmail: String(credential.metadata?.email ?? credential.providerAccountUsername),
      calendarId: selected,
      calendarName: z.string().min(1).max(1024).parse(calendar.summary),
      operation,
      occurrenceScope,
      eventId,
      expectedVersion: raw ? z.string().min(1).parse(raw.etag) : undefined,
      sendUpdates: z.enum(['all', 'externalOnly', 'none']).parse(args.sendUpdates),
      before,
      changes,
    })) as Omit<CalendarMutationPreview, 'digest'>;

    return { ...preview, digest: externalOperationDigest(preview) };
  }

  async executeMutation(
    userId: string,
    preview: CalendarMutationPreview,
    context: CalendarMutationContext
  ): Promise<Record<string, unknown>> {
    if (preview.provider !== 'google') throw invalid('Incorrect calendar provider.');

    const revalidate = async () => {
      context.abortSignal?.throwIfAborted();
      const current = await this.prepareMutation(userId, preview.operation, preview as unknown as Record<string, unknown>);
      if (current.digest !== preview.digest)
        throw new AppError(409, 'Calendar event changed. Request a new preview and approval.', { code: 'calendar_approval_changed' });
    };

    return this.approved.execute({
      userId, operationKey: context.operationKey, provider: 'google', providerAccountId: preview.providerAccountId,
      operation: `calendar.${preview.operation}`, digest: preview.digest,
    }, context, revalidate, markDispatched => this.dispatch(userId, preview, context, markDispatched),
      preview.operation === 'create' ? { reconcile: () => this.reconcileCreate(userId, preview, context) } : undefined);
  }

  private async dispatch(
    userId: string,
    preview: CalendarMutationPreview,
    context: CalendarMutationContext,
    markDispatched: () => void
  ): Promise<Record<string, unknown>> {
    let credential = await this.accounts.authorizedCredential(userId, 'calendar.write', preview.providerAccountId);

    const query = { sendUpdates: preview.sendUpdates, conferenceDataVersion: '1' };

    const mutation = await this.mutationRequest(credential, preview, context.operationKey);
    const recheck = await context.verifyAttendees?.();
    credential = await this.accounts.authorizedCredential(userId, 'calendar.write', preview.providerAccountId);
    if (String(credential.metadata?.email ?? credential.providerAccountUsername) !== preview.accountEmail)
      throw new AppError(409, 'Calendar account changed. Request a new approval.', { code: 'calendar_approval_changed' });
    await context.authorizeDispatch!();
    if (recheck) await recheck();
    context.abortSignal!.throwIfAborted();
    markDispatched();

    const result = await this.accounts.withAuthorization(credential, token =>
      this.gateway.calendar(token, mutation.method, eventPath(preview.calendarId, preview.eventId),
        query, mutation.body, context.abortSignal, preview.expectedVersion));

    assertGoogleEventTimes(preview.changes, result);

    return {
      provider: 'google',
      providerAccountId: preview.providerAccountId,
      calendarId: preview.calendarId,
      status: 'succeeded',
      eventId: preview.eventId ?? providerId(result.id) ?? mutation.body?.id,
      ...(result.start ? { start: googleEventTime(result.start) } : {}),
      ...(result.end ? { end: googleEventTime(result.end) } : {}),
      ...approvedTimeRange(preview.changes)
    };
  }

  private async mutationRequest(
    credential: OAuthToken,
    preview: CalendarMutationPreview,
    operationKey: string
  ): Promise<{ method: 'POST' | 'PATCH' | 'DELETE'; body?: Record<string, unknown> }> {
    if (preview.operation === 'cancel') return { method: 'DELETE' };

    if (preview.operation === 'create') {
      const id = creationId(preview.providerAccountId, operationKey);

      return { method: 'POST', body: { ...googleNativeChanges(preview.changes), id } };
    }

    if (preview.operation === 'respond') {
      const raw = await this.accounts.withAuthorization(credential, token =>
        this.gateway.calendar(token, 'GET', eventPath(preview.calendarId, preview.eventId), { timeZone: 'UTC' }));
      assertGoogleMutationEvent(calendarEvent(raw, preview.calendarId), preview.eventId, preview.operation, preview.changes);
      if (raw.etag !== preview.expectedVersion || array(raw.attendees).filter(attendee => attendee.self === true).length !== 1)
        throw new AppError(409, 'Calendar invitation changed after approval.', { code: 'calendar_approval_changed' });

      return {
        method: 'PATCH',
        body: { attendees: array(raw.attendees).map(attendee => attendee.self === true ? { ...attendee, responseStatus: preview.changes.responseStatus } : attendee) }
      };
    }

    // PATCH deliberately omits conferenceData and other unrelated provider-owned event fields.
    return { method: 'PATCH', body: googleNativeChanges(preview.changes, preview.before) };
  }

  private async selectedCalendar(userId: string, accountId: string, value: unknown): Promise<string> {
    return calendarId.parse(value ?? await this.repository.preferredCalendar(userId, 'google', accountId) ?? 'primary');
  }

  private async reconcileCreate(
    userId: string,
    preview: CalendarMutationPreview,
    context: CalendarMutationContext
  ): Promise<Record<string, unknown> | undefined> {
    const credential = await this.accounts.authorizedCredential(userId, 'calendar.write', preview.providerAccountId);

    const eventId = creationId(preview.providerAccountId, context.operationKey);

    const event = await this.accounts.withAuthorization(credential, token =>
      this.gateway.calendar(token, 'GET', eventPath(preview.calendarId, eventId), { timeZone: 'UTC' }));
    if (event.id !== eventId) return undefined;

    assertGoogleEventTimes(preview.changes, event);

    return {
      provider: 'google',
      providerAccountId: preview.providerAccountId,
      calendarId: preview.calendarId,
      eventId,
      status: 'succeeded',
      ...(event.start ? { start: googleEventTime(event.start) } : {}),
      ...(event.end ? { end: googleEventTime(event.end) } : {}),
      ...approvedTimeRange(preview.changes)
    };
  }
}

function creationId(providerAccountId: string, operationKey: string): string {
  return externalOperationDigest(['google', providerAccountId, operationKey]);
}

function approvedTimeRange(changes: Record<string, unknown>): Record<string, unknown> {
  const times = { ...(changes.start ? { start: changes.start } : {}), ...(changes.end ? { end: changes.end } : {}) };

  return Object.keys(times).length ? { approvedTimeRange: times } : {};
}

function eventPath(selected: string, eventId?: string): string {
  return `/calendars/${encodeURIComponent(selected)}/events${eventId ? `/${encodeURIComponent(eventId)}` : ''}`;
}

function optionalId(value: unknown): string | undefined {
  return value === undefined ? undefined : calendarId.parse(value);
}

function array(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(object) : [];
}

const busyTimestamp = z.iso.datetime({ offset: true });

function availability(result: Record<string, unknown>, selected: string): Record<string, unknown> {
  const calendar = object(object(result.calendars)[selected]);
  const busy = array(calendar.busy);
  const errors = array(calendar.errors);

  const intervals = busy.slice(0, 200).flatMap(({ start, end }) =>
    typeof start === 'string' && typeof end === 'string' && busyTimestamp.safeParse(start).success
      && busyTimestamp.safeParse(end).success && Date.parse(start) < Date.parse(end)
      ? [{ start, end }] : []);
  const incomplete = !Array.isArray(calendar.busy) || intervals.length !== busy.length
    || (calendar.errors !== undefined && (!Array.isArray(calendar.errors) || errors.length > 0));

  return {
    busy: intervals,
    errors: errors.slice(0, 10).flatMap(({ domain, reason }) =>
      typeof domain === 'string' && typeof reason === 'string' ? [{ domain, reason }] : []),
    incomplete,
    ...(incomplete ? unknownAvailability : {}),
  };
}
