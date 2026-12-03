import { act, renderHook, waitFor } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { MemoryRouter, NavigationType, Router, useLocation, useNavigate, type Location, type Navigator, type To } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { useFleetViewState } from './useFleetViewState';

function renderView(initialEntry = '/connected-devices', enabled = true) {
  return renderHook(() => ({ ...useFleetViewState(enabled), location: useLocation(), navigate: useNavigate() }), {
    wrapper: ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[initialEntry]}>{children}</MemoryRouter>,
  });
}

describe('fleet view navigation', () => {
  it('reads bookmarks on mount and restores tabs, filters and sorting through Back/Forward', async () => {
    const { result } = renderView('/connected-devices?tab=events&eventDevice=pi-1&severity=warn&sort=name#history');
    expect(result.current.view.eventDevice).toBe('pi-1');

    await act(() => result.current.updateView({ tab: 'commands', commandStatus: 'attention', sort: 'attention' }));
    expect(result.current.view.tab).toBe('commands');
    expect(result.current.location.hash).toBe('#history');

    await act(() => result.current.navigate(-1));
    await waitFor(() => expect(result.current.view.tab).toBe('events'));
    expect(result.current.view.eventSeverity).toBe('warn');
    expect(result.current.view.sort).toBe('name');

    await act(() => result.current.navigate(1));
    await waitFor(() => expect(result.current.view.tab).toBe('commands'));
    expect(result.current.view.commandStatus).toBe('attention');
    expect(result.current.view.sort).toBe('attention');
  });

  it('replaces typing entries and returns from investigations using real history', async () => {
    const { result } = renderView('/connected-devices?tab=commands&commandStatus=attention');
    await act(() => result.current.updateView({ tab: 'devices', deviceSearch: 'pi-1' }, { remember: true }));
    expect(result.current.previousView?.tab).toBe('commands');

    await act(() => result.current.returnToPrevious());
    expect(result.current.view.tab).toBe('commands');
    expect(result.current.previousView).toBeUndefined();

    await act(() => result.current.updateView({ tab: 'events' }));
    await act(() => result.current.updateView({ eventType: 'sensor' }, { replace: true }));
    await act(() => result.current.updateView({ eventType: 'sensor.motion' }, { replace: true }));
    await act(() => result.current.navigate(-1));
    expect(result.current.view.tab).toBe('commands');
  });

  it('keeps settings controls local and leaves their route untouched', async () => {
    const { result } = renderView('/settings?tab=profile', false);
    await act(() => result.current.updateView({ tab: 'devices', deviceSearch: 'pi' }));

    expect(result.current.view.deviceSearch).toBe('pi');
    expect(result.current.location.search).toBe('?tab=profile');
  });

  it('keeps the investigation origin through typing and pushed filters, then returns past those entries', async () => {
    const originSearch = '?tab=events&eventDevice=pi-1&severity=warn';
    const { result } = renderView(`/connected-devices${originSearch}`);
    await act(() => result.current.updateView({ tab: 'commands', commandDevice: 'pi-1' }, { remember: true }));
    await act(() => result.current.updateView({ commandAction: 'camera.capture' }, { replace: true }));
    expect(result.current.previousView?.tab).toBe('events');
    await act(() => result.current.updateView({ commandStatus: 'attention' }));
    await act(() => result.current.updateView({ sort: 'name' }));
    expect(result.current.previousView?.eventSeverity).toBe('warn');

    await act(() => result.current.returnToPrevious());
    expect(result.current.location.search).toBe(originSearch);
    expect(result.current.view.tab).toBe('events');
    expect(result.current.view.commandAction).toBe('');
    expect(result.current.previousView).toBeUndefined();

    await act(() => result.current.navigate(1));
    expect(result.current.view.tab).toBe('commands');
    expect(result.current.view.commandAction).toBe('camera.capture');
    expect(result.current.previousView?.tab).toBe('events');
  });

  it('restores nested investigation origins after browser Back/Forward and drops them on top-level navigation', async () => {
    const { result } = renderView('/connected-devices?tab=events&severity=warn');
    await act(() => result.current.updateView({ tab: 'commands', commandDevice: 'pi-1' }, { remember: true }));
    await act(() => result.current.updateView({ commandStatus: 'attention' }));
    await act(() => result.current.updateView({ tab: 'devices', deviceSearch: 'pi-1' }, { remember: true }));
    await act(() => result.current.updateView({ sort: 'last-seen' }));
    await act(() => result.current.navigate(-1));
    await act(() => result.current.navigate(1));

    await act(() => result.current.returnToPrevious());
    expect(result.current.view.tab).toBe('commands');
    expect(result.current.view.commandStatus).toBe('attention');
    expect(result.current.previousView?.tab).toBe('events');
    await act(() => result.current.returnToPrevious());
    expect(result.current.view.tab).toBe('events');
    expect(result.current.view.eventSeverity).toBe('warn');

    await act(() => result.current.updateView({ tab: 'commands' }, { remember: true }));
    await act(() => result.current.updateView({ tab: 'commands' }));
    expect(result.current.previousView).toBeUndefined();
  });

  it('combines rapid filter edits and keeps the correct return distance after Back', async () => {
    const { result } = renderView('/connected-devices?tab=events&severity=warn');
    await act(() => result.current.updateView({ tab: 'commands' }, { remember: true }));
    await act(() => {
      result.current.updateView({ commandAction: 'camera' }, { replace: true });
      result.current.updateView({ commandStatus: 'attention' });
      result.current.updateView({ commandRuntime: 'local_agent' });
    });
    expect(result.current.view.commandAction).toBe('camera');
    expect(result.current.view.commandStatus).toBe('attention');
    expect(result.current.view.commandRuntime).toBe('local_agent');

    await act(() => result.current.returnToPrevious());
    expect(result.current.view.tab).toBe('events');
    expect(result.current.view.eventSeverity).toBe('warn');
    await act(() => result.current.updateView({ eventType: 'sensor.motion' }));
    expect(result.current.view.tab).toBe('events');
    expect(result.current.view.commandAction).toBe('');
    expect(result.current.view.eventType).toBe('sensor.motion');
  });

  it('keeps newer edits pending when an intermediate router transition commits', async () => {
    const origin: Location = { pathname: '/connected-devices', search: '?tab=events', hash: '', key: 'origin', state: null };
    const requests: Location[] = [];
    const record = (to: To, state?: unknown) => {
      if (typeof to === 'string') throw new Error('Expected a resolved router location');
      requests.push({ ...origin, ...to, state, key: `request-${requests.length}` });
    };
    const go = vi.fn();
    const navigator: Navigator = { createHref: () => '/connected-devices', go, push: record, replace: record };
    let commit!: (location: Location, type?: NavigationType) => void;
    const Wrapper = ({ children }: { children: ReactNode }) => {
      const [snapshot, setSnapshot] = useState({ location: origin, type: NavigationType.Push });
      commit = (location, type = NavigationType.Push) => setSnapshot({ location, type });

      return <Router location={snapshot.location} navigationType={snapshot.type} navigator={navigator}>{children}</Router>;
    };
    const { result } = renderHook(() => useFleetViewState(true), { wrapper: Wrapper });
    await act(() => result.current.updateView({ tab: 'commands' }, { remember: true }));
    await act(() => commit(requests[0]));
    await act(() => result.current.updateView({ commandAction: 'camera' }, { replace: true }));
    await act(() => result.current.updateView({ commandStatus: 'attention' }));
    await act(() => commit(requests[1], NavigationType.Replace));
    await act(() => result.current.updateView({ commandRuntime: 'local_agent' }));
    await act(() => result.current.returnToPrevious());
    expect(go).toHaveBeenLastCalledWith(-3);
    await act(() => commit(requests[3]));

    expect(result.current.view.commandAction).toBe('camera');
    expect(result.current.view.commandStatus).toBe('attention');
    expect(result.current.view.commandRuntime).toBe('local_agent');
    await act(() => result.current.returnToPrevious());
    expect(go).toHaveBeenLastCalledWith(-3);

    await act(() => result.current.updateView({ commandAction: 'uncommitted' }));
    await act(() => commit(origin, NavigationType.Pop));
    await act(() => result.current.updateView({ eventType: 'sensor.motion' }));
    await act(() => commit(requests.at(-1)!));
    expect(result.current.view.tab).toBe('events');
    expect(result.current.view.commandAction).toBe('');
  });
});
