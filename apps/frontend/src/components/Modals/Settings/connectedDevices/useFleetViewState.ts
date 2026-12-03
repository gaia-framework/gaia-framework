import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { readFleetView, writeFleetView, type FleetViewState } from './fleetViewState';

interface ViewNavigationOptions {
  replace?: boolean;
  remember?: boolean;
}

interface InvestigationOrigin {
  search: string;
  stepsBack: number;
}

function isInvestigationOrigin(value: unknown): value is InvestigationOrigin {
  if (!value || typeof value !== 'object' || !('search' in value) || !('stepsBack' in value)) return false;

  return typeof value.search === 'string' && typeof value.stepsBack === 'number'
    && Number.isSafeInteger(value.stepsBack) && value.stepsBack > 0;
}

function readTrail(state: unknown): InvestigationOrigin[] {
  if (!state || typeof state !== 'object' || !('fleetInvestigationTrail' in state)) return [];
  const trail = state.fleetInvestigationTrail;
  return Array.isArray(trail) ? trail.filter(isInvestigationOrigin).slice(-20) : [];
}

function nextTrail(trail: InvestigationOrigin[], search: string, options: {
  reset: boolean;
  remember: boolean;
  replace: boolean;
}) {
  if (options.reset) return [];

  const next = trail.map(origin => ({ ...origin, stepsBack: origin.stepsBack + Number(!options.replace) }));
  return options.remember ? [...next, { search, stepsBack: 1 }].slice(-20) : next;
}

function rangeRevision(state: unknown, field: 'eventRangeRevision' | 'commandRangeRevision') {
  if (!state || typeof state !== 'object') return 0;
  const value = (state as Record<string, unknown>)[field];
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : 0;
}

export function useFleetViewState(enabled: boolean) {
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const [localView, setLocalView] = useState(() => readFleetView(''));
  const pendingNavigation = useRef<{ pathname: string; search: string; state: Record<string, unknown> } | undefined>(undefined);

  // Intermediate transitions must not discard newer queued edits. A POP or a
  // different page deliberately abandons them; the matching request completes them.
  useLayoutEffect(() => {
    const pending = pendingNavigation.current;
    const deliveredId = location.state && typeof location.state === 'object' ? location.state.fleetViewNavigationId : undefined;
    if (navigationType === 'POP' || (pending && (
      location.pathname !== pending.pathname || deliveredId === pending.state.fleetViewNavigationId
    ))) pendingNavigation.current = undefined;
  }, [location, navigationType]);

  const parsed = useMemo(() => enabled ? readFleetView(location.search) : localView, [enabled, location.search, localView]);
  const eventRevision = rangeRevision(location.state, 'eventRangeRevision');
  const commandRevision = rangeRevision(location.state, 'commandRangeRevision');
  const { from: eventFrom, to: eventTo } = parsed.eventTimeRange;
  const { from: commandFrom, to: commandTo } = parsed.commandTimeRange;
  // Unrelated query edits must not erase unapplied date inputs. Explicit range
  // resets get a revision so clearing an already-empty applied range still works.
  const eventRange = useMemo(() => ({ revision: eventRevision, value: { from: eventFrom, to: eventTo } }), [eventFrom, eventTo, eventRevision]);
  const commandRange = useMemo(() => ({ revision: commandRevision, value: { from: commandFrom, to: commandTo } }), [commandFrom, commandTo, commandRevision]);
  const view = useMemo(() => ({ ...parsed, eventTimeRange: eventRange.value, commandTimeRange: commandRange.value }), [parsed, eventRange, commandRange]);
  const trail = enabled ? readTrail(location.state) : [];
  const previousOrigin = trail.at(-1);
  const previousView = previousOrigin ? readFleetView(previousOrigin.search) : undefined;

  const updateView = useCallback((patch: Partial<FleetViewState>, options: ViewNavigationOptions = {}) => {
    if (!enabled) {
      setLocalView(current => ({ ...current, ...patch }));
      return;
    }

    // Router transitions may batch several input events before rendering. Build
    // each edit on the latest requested URL, then reset that base after navigation.
    const current = pendingNavigation.current ?? location;
    const next = { ...readFleetView(current.search), ...patch };
    const search = writeFleetView(current.search, next);
    const resetsRange = patch.eventTimeRange !== undefined || patch.commandTimeRange !== undefined;
    const resetTrail = patch.tab !== undefined && !options.remember;
    if (search === current.search && !resetsRange && !resetTrail) return;

    const existingState = current.state && typeof current.state === 'object' ? current.state : {};
    const replace = !options.remember && Boolean(options.replace || search === current.search);
    const history = nextTrail(readTrail(current.state), current.search, {
      reset: resetTrail, remember: Boolean(options.remember), replace,
    });
    const state = {
      ...existingState, fleetInvestigationTrail: history,
      fleetViewNavigationId: crypto.randomUUID(),
      eventRangeRevision: rangeRevision(current.state, 'eventRangeRevision') + Number(patch.eventTimeRange !== undefined),
      commandRangeRevision: rangeRevision(current.state, 'commandRangeRevision') + Number(patch.commandTimeRange !== undefined),
    };
    pendingNavigation.current = { pathname: location.pathname, search, state };

    navigate({ pathname: location.pathname, search, hash: location.hash }, {
      replace, state,
      preventScrollReset: true,
    });
  }, [enabled, location, navigate]);

  const returnToPrevious = () => {
    const currentState = pendingNavigation.current?.state ?? location.state;
    const origin = enabled ? readTrail(currentState).at(-1) : undefined;
    if (!origin) return;

    pendingNavigation.current = undefined;
    navigate(-origin.stepsBack);
  };

  return { view, updateView, previousView, returnToPrevious };
}
