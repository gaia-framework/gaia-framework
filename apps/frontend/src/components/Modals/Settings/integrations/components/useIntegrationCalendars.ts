import { useCallback, useEffect, useRef, useState } from 'react';
import type { IntegrationCalendars, IntegrationCalendarSummary } from '@gaia-framework/core-sdk';
import type { IntegrationsService } from '../../../../../services/IntegrationsService';
import { useServices } from '../../../../../hooks/useServices';

interface CalendarRequestIdentity {
  service: IntegrationsService;
  provider: 'google' | 'microsoft';
  accountId: string;
  preferredCalendarId?: string;
  pageToken?: string;
}

interface CalendarRequest extends CalendarRequestIdentity {
  promise: Promise<IntegrationCalendars>;
}

function matchesCalendarRequest(
  request: CalendarRequest | undefined,
  identity: CalendarRequestIdentity
): request is CalendarRequest {
  return request !== undefined
    && request.service === identity.service
    && request.provider === identity.provider
    && request.accountId === identity.accountId
    && request.preferredCalendarId === identity.preferredCalendarId
    && request.pageToken === identity.pageToken;
}

export function useIntegrationCalendars(
  provider: 'google' | 'microsoft',
  accountId: string,
  preferredCalendarId?: string
) {
  const { integrationsService } = useServices();
  const [calendars, setCalendars] = useState<IntegrationCalendarSummary[]>([]);
  const [selected, setSelected] = useState(preferredCalendarId ?? '');
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ message: string; pageToken?: string }>();
  const [notice, setNotice] = useState<string>();
  const [nextPage, setNextPage] = useState<string>();
  const generation = useRef(0);
  const loadingGeneration = useRef<number | undefined>(undefined);
  const pendingRequest = useRef<CalendarRequest | undefined>(undefined);

  const load = useCallback(async (pageToken?: string, useSavedSelection = false) => {
    const current = generation.current;
    if (loadingGeneration.current === current) return;

    loadingGeneration.current = current;
    setLoading(true);
    setFailure(undefined);
    let request = pendingRequest.current;

    try {
      const identity = { service: integrationsService, provider, accountId, preferredCalendarId, pageToken };

      if (!matchesCalendarRequest(request, identity)) {
        request = {
          ...identity,
          promise: integrationsService.listIntegrationCalendars(provider, accountId, pageToken)
        };
        pendingRequest.current = request;
      }

      const result = await request.promise;
      if (current !== generation.current) return;

      setCalendars(existing => pageToken
        ? [...new Map([...existing, ...result.calendars].map(item => [item.id, item])).values()]
        : result.calendars);
      setSelected(existing => useSavedSelection
        ? result.preferredCalendarId ?? preferredCalendarId ?? ''
        : existing || result.preferredCalendarId || preferredCalendarId || '');
      setNotice(previous => result.notice ?? (pageToken ? previous : undefined));
      setNextPage(result.nextPageToken);
    } catch {
      if (current === generation.current) setFailure({
        pageToken,
        message: `${pageToken ? 'More calendars' : 'Calendars'} could not be loaded. Try loading them again.`
      });
    } finally {
      if (pendingRequest.current === request) pendingRequest.current = undefined;

      if (current === generation.current) {
        loadingGeneration.current = undefined;
        setLoading(false);
      }
    }
  }, [integrationsService, provider, accountId, preferredCalendarId]);

  useEffect(() => {
    generation.current += 1;
    setCalendars([]);
    setNotice(undefined);
    setSelected(preferredCalendarId ?? '');
    setNextPage(undefined);
    void load(undefined, true);

    return () => { generation.current += 1; };
  }, [load, preferredCalendarId]);

  return {
    calendars, selected, setSelected, loading, error: failure?.message, notice, nextPage,
    retry: () => failure ? load(failure.pageToken) : undefined,
    loadMore: () => nextPage ? load(nextPage) : undefined,
  };
}
