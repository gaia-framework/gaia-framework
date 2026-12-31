import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRunToolNames } from './useRunToolNames';
import { interactivePreferenceKey } from './useInteractivePreference';
import type { Settings } from '../types';

const tools = { listTools: vi.fn() };
const settings: Pick<Settings, 'enabledTools' | 'codeChat' | 'codeSuggestionsFor'> = {
  enabledTools: { search: true, present_ui: true, interactiveAnswers: true, prepare_code_task: true },
};
const access = vi.fn();
const catalog = [{ provider: 'gaia-framework', id: 'interactiveAnswers', functions: [{ name: 'present_ui' }] }];
const auth = { currentUser: { id: 'owner' }, isLoggedIn: true, authResolved: true };
const scope = interactivePreferenceKey('owner')!;
let assistant: { tools: { name: string }[] } | undefined;

vi.mock('./useSettings', () => ({ useSettings: () => ({ settings }) }));
vi.mock('./useAuth', () => ({ useAuth: () => auth }));
vi.mock('./useServices', () => ({ useServices: () => ({ toolService: tools }) }));
vi.mock('./useAssistant', () => ({ useAssistant: () => ({ currentAssistant: assistant }) }));
vi.mock('../pages/Code/access/useCodeCapabilities', () => ({ useCodeAccess: (enabled: boolean) => access(enabled) }));

describe('Interactive answer availability', () => {
  beforeEach(() => {
    tools.listTools.mockReset();
    access.mockReset().mockReturnValue({ caps: null });
    delete settings.codeChat;
    delete settings.codeSuggestionsFor;
    localStorage.clear();
    auth.currentUser.id = 'owner';
    assistant = undefined;
  });

  it('scopes draft suggestions to this user and server, independently of task controls', () => {
    const caps = { chatDelegation: true, canCreate: true, chatTasks: true, chatTaskPolicy: 'confirm' };
    access.mockReturnValue({ caps });
    const view = renderHook((enabled: boolean) => useRunToolNames(enabled).runToolNames, { initialProps: true });
    expect(access).toHaveBeenLastCalledWith(false);
    expect(view.result.current).toEqual(['search']);
    settings.codeSuggestionsFor = scope;
    view.rerender(true);
    expect(access).toHaveBeenLastCalledWith(true);
    expect(view.result.current).toEqual(['search', 'prepare_code_task']);
    auth.currentUser.id = 'other';
    view.rerender(true);
    expect(view.result.current).toEqual(['search']);
    auth.currentUser.id = 'owner';
    view.rerender(false);
    expect(view.result.current).toEqual(['search']);
    access.mockReturnValue({ caps: { ...caps, chatDelegation: false } });
    view.rerender(true);
    expect(view.result.current).toEqual(['search']);
    access.mockReturnValue({ caps: { ...caps, canCreate: false } });
    view.rerender(true);
    expect(view.result.current).toEqual(['search']);
  });

  it('preserves a scoped control opt-in and requires a new opt-in after a policy change', () => {
    const caps = { chatDelegation: true, canCreate: true, chatTasks: true, chatTaskPolicy: 'confirm' };
    settings.codeChat = { scope, policy: 'confirm' };
    access.mockReturnValue({ caps });
    const view = renderHook(() => useRunToolNames(true).runToolNames);
    expect(view.result.current).toContain('start_code_task');
    expect(view.result.current).not.toContain('prepare_code_task');
    settings.codeSuggestionsFor = scope;
    view.rerender();
    expect(view.result.current).toContain('prepare_code_task');
    expect(view.result.current).toContain('start_code_task');
    access.mockReturnValue({ caps: { ...caps, chatTaskPolicy: 'automatic' } });
    view.rerender();
    expect(view.result.current).toEqual(['search', 'prepare_code_task']);
    assistant = { tools: [{ name: 'docs' }] };
    view.rerender();
    expect(view.result.current).toEqual(['docs']);
    expect(access).toHaveBeenLastCalledWith(false);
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
