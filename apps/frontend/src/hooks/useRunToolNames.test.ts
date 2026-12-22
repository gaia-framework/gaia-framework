import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRunToolNames } from './useRunToolNames';
import { interactivePreferenceKey } from './useInteractivePreference';

const tools = { listTools: vi.fn() };
const settings = { enabledTools: { search: true, present_ui: true, interactiveAnswers: true } };
const catalog = [{ provider: 'gaia-framework', id: 'interactiveAnswers', functions: [{ name: 'present_ui' }] }];
const auth = { currentUser: { id: 'owner' }, isLoggedIn: true, authResolved: true };
const scope = interactivePreferenceKey('owner')!;
let assistant: { tools: { name: string }[] } | undefined;

vi.mock('./useSettings', () => ({ useSettings: () => ({ settings }) }));
vi.mock('./useAuth', () => ({ useAuth: () => auth }));
vi.mock('./useServices', () => ({ useServices: () => ({ toolService: tools }) }));
vi.mock('./useAssistant', () => ({ useAssistant: () => ({ currentAssistant: assistant }) }));

describe('Interactive answer availability', () => {
  beforeEach(() => {
    tools.listTools.mockReset();
    localStorage.clear();
    auth.currentUser.id = 'owner';
    assistant = undefined;
  });

  it('does no extra work until enabled, then checks the exact registration', async () => {
    tools.listTools.mockResolvedValueOnce(catalog);
    const view = renderHook(() => useRunToolNames(true).runToolNames);
    expect(view.result.current).toEqual(['search']);
    expect(tools.listTools).not.toHaveBeenCalled();

    localStorage.setItem(scope, 'automatic');
    view.rerender();
    expect(view.result.current).toEqual(['search']);
    await waitFor(() => expect(view.result.current).toEqual(['search', 'present_ui']));

    localStorage.removeItem(scope);
    view.rerender();
    expect(view.result.current).toEqual(['search']);
    tools.listTools.mockResolvedValueOnce([{ ...catalog[0], id: 'other' }]);
    localStorage.setItem(scope, 'automatic');
    await act(async () => view.rerender());
    expect(view.result.current).toEqual(['search']);
  });

  it('does not send a stale name when the server is unavailable', async () => {
    localStorage.setItem(scope, 'automatic');
    tools.listTools.mockRejectedValueOnce(new Error('Unavailable'));
    const view = renderHook(() => useRunToolNames(true).runToolNames);
    await act(async () => { await Promise.resolve(); });
    expect(view.result.current).toEqual(['search']);
  });

  it('respects ordinary assistant selections and excludes stale personal presentation tools', () => {
    localStorage.setItem(scope, 'automatic');
    assistant = { tools: [{ name: 'docs' }, { name: 'present_ui' }] };
    const view = renderHook(() => useRunToolNames(true).runToolNames);
    expect(view.result.current).toEqual(['docs']);
    expect(tools.listTools).not.toHaveBeenCalled();
  });

  it('ignores invalid modes, unavailable models, and a similarly named tool from another provider', async () => {
    localStorage.setItem(scope, 'true');
    const view = renderHook((enabled: boolean) => useRunToolNames(enabled, scope), { initialProps: true });
    localStorage.setItem(scope, 'on-request');
    view.rerender(false);
    expect(tools.listTools).not.toHaveBeenCalled();
    tools.listTools.mockResolvedValueOnce([{ ...catalog[0], provider: 'other' }]);
    await act(async () => view.rerender(true));
    expect(view.result.current.runToolNames).toEqual(['search']);
    expect(view.result.current.onRequestScope).toBeUndefined();
  });

  it('invalidates the selected presentation and catalog immediately on an account switch', async () => {
    tools.listTools.mockResolvedValue(catalog);
    const second = interactivePreferenceKey('second')!;
    localStorage.setItem(scope, 'on-request');
    localStorage.setItem(second, 'on-request');
    const view = renderHook(() => useRunToolNames(true, scope));
    await waitFor(() => expect(view.result.current.runToolNames).toEqual(['search', 'present_ui']));
    auth.currentUser.id = 'second';
    view.rerender();
    expect(view.result.current.onRequestScope).toBeUndefined();
    await waitFor(() => expect(view.result.current.onRequestScope).toBe(second));
    expect(view.result.current.runToolNames).toEqual(['search']);
  });
});
