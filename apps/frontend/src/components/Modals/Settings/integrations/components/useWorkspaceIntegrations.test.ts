import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspaceIntegrations, type WorkspaceConnectionService, type WorkspaceAccount } from './useWorkspaceIntegrations';

type Account = WorkspaceAccount<'calendar.read' | 'calendar.write', 'calendar'>;

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState({}, '', '/#settings/integrations');
});

describe.each(['google', 'microsoft'] as const)('%s account state recovery', provider => {
  it.each(['save', 'connect', 'setDefault', 'refresh'] as const)(
    'blocks stale account changes after %s cannot reload canonical state, then recovers on refresh',
    async operation => {
      const account: Account = {
        providerAccountId: 'account', enabledCapabilities: ['calendar.read'],
        grantedCapabilities: ['calendar.read', 'calendar.write'], isDefaultFor: [],
      };
      const service = {
        list: vi.fn().mockResolvedValueOnce({ accounts: [account], defaults: {} })
          .mockRejectedValue(new Error('Account state unavailable')),
        transaction: vi.fn(),
        start: vi.fn().mockRejectedValue(new Error('Consent start unavailable')),
        save: vi.fn().mockResolvedValue(undefined),
        setDefault: vi.fn().mockResolvedValue(undefined),
        disconnect: vi.fn().mockResolvedValue(undefined),
      } satisfies WorkspaceConnectionService<'calendar.read' | 'calendar.write', 'calendar', Account>;
      const options = { provider, label: provider, storageKey: `test.${provider}`, services: ['calendar'] as const };
      const { result } = renderHook(() => useWorkspaceIntegrations(service, options));

      await waitFor(() => expect(result.current.loading).toBe(false));
      await act(async () => {
        if (operation === 'save') await result.current.save('account', ['calendar.write']);
        if (operation === 'connect') await result.current.connect(['calendar.write'], 'account');
        if (operation === 'setDefault') await result.current.setDefault('calendar', 'account');
        if (operation === 'refresh') await result.current.refresh();
      });

      expect(result.current.unverifiedAccountIds).toEqual(['account']);
      expect(result.current.error).toContain('Reload before trying again');
      expect(result.current.busy).toBe(false);
      const savedCalls = service.save.mock.calls.length;
      const defaultCalls = service.setDefault.mock.calls.length;
      const consentCalls = service.start.mock.calls.length;

      await act(async () => {
        await result.current.save('account', ['calendar.read']);
        await result.current.connect(['calendar.read'], 'account');
        await result.current.setDefault('calendar', 'account');
      });

      expect(service.save).toHaveBeenCalledTimes(savedCalls);
      expect(service.setDefault).toHaveBeenCalledTimes(defaultCalls);
      expect(service.start).toHaveBeenCalledTimes(consentCalls);

      const current: Account = { ...account, enabledCapabilities: ['calendar.write'] };
      service.list.mockResolvedValue({ accounts: [current], defaults: { calendar: 'account' } });
      await act(() => result.current.refresh());

      expect(result.current.unverifiedAccountIds).toEqual([]);
      expect(result.current.error).toBeUndefined();
      expect(result.current.accounts[0].enabledCapabilities).toEqual(['calendar.write']);
      expect(result.current.accounts[0].isDefaultFor).toEqual(['calendar']);

      await act(() => result.current.save('account', ['calendar.read']));
      expect(service.save).toHaveBeenCalledTimes(savedCalls + 1);
    },
  );
});


describe.each(['google', 'microsoft'] as const)('%s consent navigation lifecycle', provider => {
  it.each(['start', 'save'] as const)('does not continue delayed %s after Settings closes', async stage => {
    let resolvePending!: () => void;
    const pending = new Promise<void>(resolve => {
      resolvePending = resolve;
    });
    const account: Account = {
      providerAccountId: 'account', enabledCapabilities: ['calendar.read'],
      grantedCapabilities: ['calendar.read'], isDefaultFor: [],
    };
    const service = {
      list: vi.fn().mockResolvedValue({ accounts: [account], defaults: {} }),
      transaction: vi.fn(),
      start: vi.fn(async () => {
        if (stage === 'start') await pending;
        return { txnId: 'late-transaction', url: 'https://consent.example.test/' };
      }),
      save: vi.fn(async () => { if (stage === 'save') await pending; }),
      setDefault: vi.fn(),
      disconnect: vi.fn(),
    } satisfies WorkspaceConnectionService<'calendar.read' | 'calendar.write', 'calendar', Account>;
    const options = { provider, label: provider, storageKey: `test.${provider}`, services: ['calendar'] as const };
    const navigate = vi.fn();
    const { result, unmount } = renderHook(() => useWorkspaceIntegrations(service, options, navigate));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let operation: Promise<void> | undefined;
    act(() => { operation = result.current.connect(['calendar.read'], stage === 'save' ? 'account' : undefined); });
    await waitFor(() => expect(stage === 'save' ? service.save : service.start).toHaveBeenCalledTimes(1));
    unmount();
    await act(async () => {
      resolvePending();
      await operation;
    });

    expect(navigate).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(options.storageKey)).toBeNull();
    expect(service.list).toHaveBeenCalledTimes(1);
    if (stage === 'save') expect(service.start).not.toHaveBeenCalled();
  });
});
