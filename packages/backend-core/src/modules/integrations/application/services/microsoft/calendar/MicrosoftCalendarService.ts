import { inject, injectable } from 'inversify';
import { z } from 'zod';
import { IntegrationTypes } from '../../../../infrastructure/di/types.js';
import type {
  CalendarIntegrationService,
  CalendarMutation,
  CalendarMutationPreview,
  CalendarReadOperation,
  CalendarSummary,
  CalendarMutationContext,
} from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import type { MicrosoftGraphGateway } from '../../../ports/providers/MicrosoftGraphGateway.js';
import type { MicrosoftIntegrationRepository } from '../../../../domain/ports/repositories/MicrosoftIntegrationRepository.js';
import type { MicrosoftAccount } from '../../../../domain/models/MicrosoftIntegration.js';
import { ApprovedExternalOperationService } from '../../ApprovedExternalOperationService.js';
import { externalOperationDigest } from '../../ExternalOperationDigest.js';
import { MicrosoftIntegrationAppService } from '../MicrosoftIntegrationAppService.js';
import {
  boundedWindow,
  mutationChanges,
  validateEventRange,
  validateMutationScope,
  assertCompleteCalendarEvent
} from '../../calendar/CalendarPolicy.js';
import {
  validScheduleInterval,
  microsoftCalendar,
  microsoftChanges,
  microsoftEvent,
  microsoftOccurrence,
  assertMicrosoftEventTimes,
} from './MicrosoftCalendarContent.js';
import {
  encodedId,
  isMicrosoftId,
  id,
  invalid,
  object,
  optionalAccount,
  pageSize,
} from '../MicrosoftContent.js';
import { validatedPage, collectionPage } from '../MicrosoftPagination.js';
import { calendarPage, partialCalendarData, unknownAvailability } from '../../calendar/CalendarProviderData.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';

const CALENDAR_HEADERS = { Prefer: 'outlook.timezone="UTC", outlook.body-content-type="text"' };

@injectable()
export class MicrosoftCalendarService implements CalendarIntegrationService {
  constructor(
    @inject(IntegrationTypes.MicrosoftIntegrationAppService)
    private readonly accounts: MicrosoftIntegrationAppService,
    @inject(IntegrationTypes.MicrosoftGraphGateway) private readonly graph: MicrosoftGraphGateway,
    @inject(IntegrationTypes.MicrosoftIntegrationRepository)
    private readonly repository: MicrosoftIntegrationRepository,
    @inject(IntegrationTypes.ApprovedExternalOperationService)
    private readonly approved: ApprovedExternalOperationService,
  ) {}

  availableCapabilities(userId: string): Promise<string[]> {
    return this.accounts.availableCapabilities(userId);
  }

  async listForSettings(
    userId: string,
    accountId: string,
    pageToken?: unknown,
  ): Promise<Record<string, unknown>> {
    const capability = await this.settingsCapability(userId, accountId);

    return this.accounts.withAccess(userId, accountId, capability, (token, account) =>
      this.calendars(token, account, { pageToken }),
    );
  }

  async prepareRead(
    userId: string,
    operation: CalendarReadOperation,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.accounts.withAccess(userId, optionalAccount(args), 'calendar.read', async (token, account) => {
      const calendarId = operation === 'calendars' ? undefined : await this.selected(token, account, args.calendarId);

      return { ...args, providerAccountId: account.providerAccountId, ...(calendarId === undefined ? {} : { calendarId }) };
    });
  }

  async read(
    userId: string,
    operation: CalendarReadOperation,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const result = await this.accounts.withAccess(
      userId,
      optionalAccount(args),
      'calendar.read',
      async (token, account) => {
        abortSignal?.throwIfAborted();
        if (operation === 'calendars') return this.calendars(token, account, args, abortSignal);

        const calendarId = await this.selected(token, account, args.calendarId, abortSignal);
        abortSignal?.throwIfAborted();
        if (operation === 'event') {
          const event = microsoftEvent(await this.event(token, calendarId, id(args.eventId), abortSignal), calendarId, account.username);
          if (event.id !== args.eventId) throw new AppError(502, 'Microsoft did not return the requested event.');
          return { providerAccountId: account.providerAccountId, event, ...(event.incomplete ? partialCalendarData : {}) };
        }

        const window = boundedWindow(args);
        if (operation === 'availability')
          return this.availability(token, account, calendarId, window, abortSignal);

        const collection = `/me/calendars/${encodedId(calendarId)}/calendarView`;
        const query = new URLSearchParams({
          startDateTime: window.timeMin,
          endDateTime: window.timeMax,
          $top: String(pageSize(args)),
          $orderby: 'start/dateTime',
        });

        if (args.query !== undefined)
          query.set(
            '$filter',
            `contains(subject,'${z.string().max(500).parse(args.query).replaceAll("'", "''")}')`,
          );

        const path = collectionPage(collection, query, args);

        const result = await this.graph.request(
          token,
          'GET',
          path,
          undefined,
          abortSignal,
          CALENDAR_HEADERS,
        );
        abortSignal?.throwIfAborted();

        const { records: events, ...quality } = calendarPage(result.value, pageSize(args), item => microsoftEvent(item, calendarId, account.username));
        return {
          providerAccountId: account.providerAccountId,
          calendarId,
          events, ...quality,
          ...(result['@odata.nextLink']
            ? { nextPageToken: validatedPage(result['@odata.nextLink'], collection) }
            : {}),
        };
      },
      abortSignal,
    );

    return { provider: 'microsoft', ...result };
  }

  private async calendars(
    token: string,
    account: MicrosoftAccount,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const collection = '/me/calendars';
    const path = collectionPage(collection, new URLSearchParams({ $top: '50' }), {
      ...args,
      maxResults: 50,
    });

    const result = await this.graph.request(token, 'GET', path, undefined, abortSignal);
    abortSignal?.throwIfAborted();
    const { records: calendars, ...quality } = calendarPage<CalendarSummary>(result.value, 50, microsoftCalendar);

    return {
      provider: 'microsoft',
      calendars, ...quality,
      preferredCalendarId: account.preferredCalendarId,
      providerAccountId: account.providerAccountId,
      ...(result['@odata.nextLink']
        ? { nextPageToken: validatedPage(result['@odata.nextLink'], collection) }
        : {}),
    };
  }

  async setPreferredCalendar(
    userId: string,
    providerAccountId: string,
    calendarId: string,
  ): Promise<void> {
    const capability = await this.settingsCapability(userId, providerAccountId);
    await this.accounts.withAccess(
      userId,
      providerAccountId,
      capability,
      async (token, account) => {
        await this.graph.request(token, 'GET', `/me/calendars/${encodedId(calendarId)}`);
        const current = await this.accounts.authorizedAccount(
          userId,
          capability,
          providerAccountId,
        );
        if (
          current.version !== account.version ||
          !(await this.repository.setPreferredCalendar(
            userId,
            providerAccountId,
            id(calendarId),
            current.version,
          ))
        )
          throw approvalChanged();
      },
    );
  }

  private async settingsCapability(
    userId: string,
    accountId: string,
  ): Promise<'calendar.read' | 'calendar.write'> {
    const account = await this.accounts.account(userId, accountId);

    return account.enabledCapabilities.includes('calendar.read')
      ? 'calendar.read'
      : 'calendar.write';
  }

  private async selected(
    token: string,
    account: MicrosoftAccount,
    value: unknown,
    abortSignal?: AbortSignal,
  ): Promise<string> {
    if (value !== undefined) return id(value);
    if (account.preferredCalendarId) return account.preferredCalendarId;

    const calendar = await this.graph.request(token, 'GET', '/me/calendar?$select=id', undefined, abortSignal);
    abortSignal?.throwIfAborted();

    return id(calendar.id);
  }

  private async availability(
    token: string,
    account: MicrosoftAccount,
    calendarId: string,
    window: { timeMin: string; timeMax: string },
    abortSignal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (account.accountKind === 'organization') {
      if (Date.parse(window.timeMax) - Date.parse(window.timeMin) > 62 * 86_400_000)
        throw invalid('Microsoft organization schedule queries support at most 62 days.');

      const calendar = await this.graph.request(
        token,
        'GET',
        `/me/calendars/${encodedId(calendarId)}`,
        undefined,
        abortSignal,
      );
      abortSignal?.throwIfAborted();
      const ownerEmail = object(calendar.owner).address;
      if (typeof ownerEmail !== 'string')
        throw invalid('Microsoft did not identify this calendar owner.');

      const result = await this.graph.request(token, 'POST', '/me/calendar/getSchedule', {
        schedules: [ownerEmail],
        startTime: {
          dateTime: new Date(window.timeMin).toISOString().replace(/Z$/, ''),
          timeZone: 'UTC',
        },
        endTime: {
          dateTime: new Date(window.timeMax).toISOString().replace(/Z$/, ''),
          timeZone: 'UTC',
        },
        availabilityViewInterval: 30,
      }, abortSignal);
      abortSignal?.throwIfAborted();

      return {
        providerAccountId: account.providerAccountId,
        calendarId,
        ...window,
        source: 'microsoft-getSchedule',
        scope:
          'owner mailbox schedule; Microsoft getSchedule does not isolate a secondary calendar',
        availability: result.value,
        ...(completeSchedule(result.value, ownerEmail, window) ? {} : unknownAvailability),
      };
    }

    const query = new URLSearchParams({
      startDateTime: window.timeMin,
      endDateTime: window.timeMax,
      $top: '50',
      $select: 'id,start,end,showAs,isCancelled,isAllDay',
    });

    let incomplete = false;
    const events = await this.graph.listAll(
      token,
      `/me/calendars/${encodedId(calendarId)}/calendarView?${query}`,
      abortSignal,
      () => { incomplete = true; },
    );
    abortSignal?.throwIfAborted();
    const busy = events.flatMap(item => {
      if (item.isCancelled === true || item.showAs === 'free') return [];
      const start = object(item.start);
      const end = object(item.end);
      if (!validScheduleInterval(start, end, item.isAllDay === true) || typeof item.showAs !== 'string' || !['busy', 'tentative', 'oof', 'workingElsewhere'].includes(item.showAs)) {
        incomplete = true;
        return [];
      }
      return [{ start, end, status: item.showAs }];
    });

    return {
      providerAccountId: account.providerAccountId,
      calendarId,
      ...window,
      source: 'accessible-calendar-events',
      limitation:
        'Derived only from accessible events in this personal account calendar; this is not an organization free/busy lookup.',
      busy,
      ...(incomplete ? unknownAvailability : {}),
    };
  }

  async prepareMutation(
    userId: string,
    operation: CalendarMutation,
    args: Record<string, unknown>,
  ): Promise<CalendarMutationPreview> {
    const providerAccountId = id(args.providerAccountId);

    return this.accounts.withAccess(
      userId,
      providerAccountId,
      'calendar.write',
      async (token, account) => {
        const calendarId = await this.selected(token, account, args.calendarId);
        const calendar = await this.graph.request(
          token,
          'GET',
          `/me/calendars/${encodedId(calendarId)}`,
        );
        if (calendar.canEdit !== true) throw invalid('Choose a writable Microsoft calendar.');

        const profile = await this.graph.request(
          token,
          'GET',
          '/me?$select=mail,userPrincipalName',
        );

        const accountEmail = z
          .email()
          .parse(profile.mail || profile.userPrincipalName);
        const changes = mutationChanges(operation, args.changes);
        const eventId = operation === 'create' ? undefined : id(args.eventId);

        const raw = eventId ? await this.event(token, calendarId, eventId) : undefined;

        const occurrenceScope = z
          .enum(['occurrence', 'series'])
          .optional()
          .parse(args.occurrenceScope);

        if (raw) microsoftOccurrence(raw, occurrenceScope);

        validateMutationScope(operation, occurrenceScope, changes);
        const before = raw ? microsoftEvent(raw, calendarId, accountEmail) : undefined;
        assertCompleteCalendarEvent(before, eventId);

        if (operation === 'create' || operation === 'update') {
          validateEventRange({
            ...(before ? { start: before.start, end: before.end } : {}),
            ...changes,
          });
          microsoftChanges(changes, before, raw?.recurrence); // Validate conversion before approving.
        }

        validateMeetingMutation(operation, changes, raw, accountEmail);
        const sendUpdates = z.enum(['all', 'externalOnly', 'none']).parse(args.sendUpdates);
        notificationPolicy(operation, sendUpdates, changes, raw);
        const preview = {
          provider: 'microsoft' as const,
          providerAccountId,
          accountEmail,
          calendarId,
          calendarName: z.string().min(1).max(1024).parse(calendar.name),
          operation,
          occurrenceScope,
          eventId,
          expectedVersion: raw ? z.string().min(1).parse(raw['@odata.etag']) : undefined,
          sendUpdates,
          before,
          changes,
        };
        // Approval checkpoints persist JSON: remove optional undefined fields before either hash.
        const frozen = JSON.parse(JSON.stringify(preview)) as typeof preview;

        return { ...frozen, digest: externalOperationDigest(frozen) };
      },
    );
  }

  executeMutation(
    userId: string,
    preview: CalendarMutationPreview,
    context: CalendarMutationContext,
  ): Promise<Record<string, unknown>> {
    if (preview.provider !== 'microsoft') throw invalid('Incorrect calendar provider.');

    return this.approved.execute(
      {
        userId,
        operationKey: context.operationKey,
        provider: 'microsoft',
        providerAccountId: preview.providerAccountId,
        operation: `calendar.${preview.operation}`,
        digest: preview.digest,
      },
      context,
      async () => {
        if (
          (
            await this.prepareMutation(
              userId,
              preview.operation,
              preview as unknown as Record<string, unknown>,
            )
          ).digest !== preview.digest
        )
          throw approvalChanged();
      },
      (markDispatched) => this.dispatch(userId, preview, context, markDispatched),
      preview.operation === 'create'
        ? { reconcile: () => this.reconcileCreate(userId, preview, context.operationKey) }
        : undefined,
    );
  }

  private reconcileCreate(
    userId: string,
    preview: CalendarMutationPreview,
    operationKey: string,
  ): Promise<Record<string, unknown> | undefined> {
    return this.accounts.withAccess(
      userId,
      preview.providerAccountId,
      'calendar.write',
      async (token) => {
        const items = await this.graph.listAll(
          token,
          `${eventPath(preview.calendarId)}?$select=id,transactionId,start,end,isAllDay,originalStartTimeZone,originalEndTimeZone&$top=50`,
        );

        const transactionId = externalOperationDigest([preview.providerAccountId, operationKey]);
        const matches = items.filter(
          (item) => item.transactionId === transactionId && isMicrosoftId(item.id),
        );
        if (matches.length !== 1) return undefined;

        const confirmedTimes = assertMicrosoftEventTimes(preview.changes, matches[0]);

        return {
          provider: 'microsoft',
          providerAccountId: preview.providerAccountId,
          calendarId: preview.calendarId,
          eventId: matches[0].id,
          status: 'succeeded',
          ...confirmedTimes,
          notifications:
            preview.sendUpdates === 'all' ? 'managed_by_microsoft' : 'no_attendee_notifications',
        };
      },
    );
  }

  private async dispatch(
    userId: string,
    preview: CalendarMutationPreview,
    context: CalendarMutationContext,
    markDispatched: () => void,
  ): Promise<Record<string, unknown>> {
    // A guest may link to this same Microsoft account. Resolve links before taking its exclusive lease.
    const recheck = await context.verifyAttendees?.();

    return this.accounts.withAccess(
      userId,
      preview.providerAccountId,
      'calendar.write',
      async (token, _account, assertAuthority) => {
        let raw: Record<string, unknown> | undefined;

        if (preview.eventId) {
          raw = await this.event(token, preview.calendarId, preview.eventId);
          assertCompleteCalendarEvent(microsoftEvent(raw, preview.calendarId, preview.accountEmail), preview.eventId);
          if (raw['@odata.etag'] !== preview.expectedVersion) throw approvalChanged();
        }

        const mutation = request(preview, context.operationKey, raw);

        await this.accounts.authorizedAccount(userId, 'calendar.write', preview.providerAccountId);
        await context.authorizeDispatch!();
        await assertAuthority();
        if (recheck) await recheck();
        context.abortSignal!.throwIfAborted();
        markDispatched();

        const result = await this.graph.request(
          token,
          mutation.method,
          mutation.path,
          mutation.body,
          context.abortSignal,
          {
            ...CALENDAR_HEADERS,
            ...(preview.expectedVersion ? { 'If-Match': preview.expectedVersion } : {}),
          },
        );

        const confirmedTimes = preview.operation === 'create' || preview.operation === 'update'
          ? assertMicrosoftEventTimes(preview.changes, result) : {};

        const eventId = preview.eventId ?? (isMicrosoftId(result.id) ? result.id : undefined);
        return {
          provider: 'microsoft',
          providerAccountId: preview.providerAccountId,
          calendarId: preview.calendarId,
          ...(eventId ? { eventId } : { incomplete: true, notice: 'Microsoft accepted the operation without returning an event ID. Check the calendar before requesting another change.' }),
          status: result.httpStatus === 202 ? 'accepted' : 'succeeded',
          ...confirmedTimes,
          notifications:
            preview.operation === 'respond'
              ? preview.sendUpdates === 'all'
                ? 'response_requested'
                : 'response_suppressed'
              : preview.sendUpdates === 'all'
                ? 'managed_by_microsoft'
                : 'no_attendee_notifications',
        };
      },
    );
  }

  private async event(token: string, calendarId: string, eventId: string, abortSignal?: AbortSignal) {
    const result = await this.graph.request(
      token,
      'GET',
      `${eventPath(calendarId)}/${encodedId(eventId)}`,
      undefined,
      abortSignal,
      CALENDAR_HEADERS,
    );
    abortSignal?.throwIfAborted();

    return result;
  }
}

function completeSchedule(value: unknown, owner: string, window: { timeMin: string; timeMax: string }): boolean {
  const schedule = Array.isArray(value) && value.length === 1 ? object(value[0]) : {};
  const slots = Math.ceil((Date.parse(window.timeMax) - Date.parse(window.timeMin)) / (30 * 60_000));
  return typeof schedule.scheduleId === 'string' && schedule.scheduleId.toLowerCase() === owner.toLowerCase()
    && !schedule.error && typeof schedule.availabilityView === 'string'
    && schedule.availabilityView.length === slots && /^[0-4]+$/.test(schedule.availabilityView);
}

function eventPath(calendarId: string): string {
  return `/me/calendars/${encodedId(calendarId)}/events`;
}

function request(
  preview: CalendarMutationPreview,
  operationKey: string,
  raw?: Record<string, unknown>,
): { method: 'POST' | 'PATCH' | 'DELETE'; path: string; body?: Record<string, unknown> } {
  const path = `${eventPath(preview.calendarId)}${preview.eventId ? `/${encodedId(preview.eventId)}` : ''}`;
  if (preview.operation === 'create')
    return {
      method: 'POST',
      path,
      body: {
        ...microsoftChanges(preview.changes),
        transactionId: externalOperationDigest([preview.providerAccountId, operationKey]),
      },
    };

  if (preview.operation === 'respond') {
    const action: Record<string, string> = {
      accepted: 'accept',
      tentative: 'tentativelyAccept',
      declined: 'decline',
    };

    return {
      method: 'POST',
      path: `${path}/${action[String(preview.changes.responseStatus)]}`,
      body: { sendResponse: preview.sendUpdates === 'all' },
    };
  }
  if (preview.operation === 'cancel')
    return array(raw?.attendees).length
      ? { method: 'POST', path: `${path}/cancel`, body: { comment: '' } }
      : { method: 'DELETE', path };

  return {
    method: 'PATCH',
    path,
    body: microsoftChanges(preview.changes, preview.before, raw?.recurrence),
  };
}

function validateMeetingMutation(
  operation: CalendarMutation,
  changes: Record<string, unknown>,
  raw: Record<string, unknown> | undefined,
  accountEmail: string,
): void {
  if (
    operation === 'respond' &&
    (!raw ||
      raw.isOrganizer === true ||
      !array(raw.attendees).some(
        (item) =>
          String(object(item.emailAddress).address).toLowerCase() === accountEmail.toLowerCase(),
      ))
  )
    throw invalid('This Microsoft account is not an invitee on the event.');
  if (
    (operation === 'update' || operation === 'cancel') &&
    array(raw?.attendees).length &&
    raw?.isOrganizer !== true
  )
    throw invalid(
      'Only the organizer can update or cancel this meeting. Use respond to accept or decline.',
    );
  if (raw?.isOnlineMeeting === true && changes.description !== undefined)
    throw invalid(
      'Description replacement is unsupported for online meetings because it could remove meeting links. Other meeting fields can be updated.',
    );
}

function notificationPolicy(
  operation: CalendarMutation,
  policy: 'all' | 'externalOnly' | 'none',
  changes: Record<string, unknown>,
  raw?: Record<string, unknown>,
): void {
  if (policy === 'externalOnly')
    throw invalid('Microsoft Calendar does not support external-only notification delivery.');
  if (
    operation !== 'respond' &&
    policy === 'none' &&
    (array(raw?.attendees).length || array(changes.attendees).length)
  )
    throw invalid(
      'Microsoft sends meeting invitations and updates automatically. Select all for changes involving attendees.',
    );
}

function array(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(object) : [];
}

function approvalChanged(): AppError {
  return new AppError(409, 'Calendar event changed. Request approval again.', {
    code: 'calendar_approval_changed',
  });
}
