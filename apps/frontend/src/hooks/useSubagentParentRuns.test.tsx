import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSubagentParentRuns } from './useSubagentParentRuns';
import { isAuthenticationRequired, SUBAGENT_AUTHENTICATION_RETRY_EVENT } from '../utils/authenticationRequired';

const { service } = vi.hoisted(() => ({ service: { listParentRuns: vi.fn() } }));
const { listParentRuns } = service;
vi.mock('./useServices', () => ({ useServices: () => ({ subagentsService: service }) }));

describe('subagent history authentication', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('keeps saved parent history while pausing failed session reads until retry', async () => {
    vi.useFakeTimers();
    const parents = [{ id: 'parent', conversationId: 'chat', status: 'completed' }];
    listParentRuns.mockResolvedValueOnce(parents).mockRejectedValue(Object.assign(new Error('Unauthorized'), { status: 401 }));
    const view = renderHook(() => useSubagentParentRuns('chat'));
    await act(async () => {});
    await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(5000); });
    expect(view.result.current.parentRuns).toEqual(parents);
    expect(view.result.current.authenticationRequired).toBe(true);
    const attempts = listParentRuns.mock.calls.length;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('gaia:subagent-activity'));
      await vi.advanceTimersByTimeAsync(120000);
    });
    expect(listParentRuns).toHaveBeenCalledTimes(attempts);
    listParentRuns.mockResolvedValue(parents);
    await act(async () => { window.dispatchEvent(new CustomEvent(SUBAGENT_AUTHENTICATION_RETRY_EVENT, { detail: 'other-chat' })); });
    expect(listParentRuns).toHaveBeenCalledTimes(attempts);
    await act(async () => { window.dispatchEvent(new CustomEvent(SUBAGENT_AUTHENTICATION_RETRY_EVENT, { detail: 'chat' })); });
    expect(view.result.current.authenticationRequired).not.toBe(true);
    expect(view.result.current.parentRuns).toEqual(parents);
  });
  it('does not turn permission, network or service errors into a sign-in requirement', () => {
    for (const error of [{ status: 403 }, { status: 429 }, { status: 503 }, new Error('Offline'), null]) {
      expect(isAuthenticationRequired(error)).toBe(false);
    }
    expect(isAuthenticationRequired({ status: 401 })).toBe(true);
  });
});
