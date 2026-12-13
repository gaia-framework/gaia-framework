import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useQueuedRunMessage } from './useQueuedRunMessage';
import type { RecoverRunResponse, RunChatService, SendRunChatMessageOptions } from '../../../services/RunChatService';

const completed = { finalStatus: 'completed', run: { id: 'original', conversationId: 'chat' } } as RecoverRunResponse;
function setup() {
  const service = { recoverRun: vi.fn<RunChatService['recoverRun']>() };
  const send = vi.fn(async () => { });
  const options = {
    scope: 'owner:chat:computer', text: 'Follow up', runId: 'original' as string | undefined,
    conversationId: 'chat', waiting: true, eligible: true, service, send,
    companion: undefined as SendRunChatMessageOptions['companion'],
  };
  const hook = renderHook((props: typeof options) => useQueuedRunMessage(props), { initialProps: options });
  act(() => hook.result.current.enqueue());

  return { ...hook, options, send, service };
}

describe('queued chat follow-up', () => {
  it('does not authorize interpreting a queued message after a later opt-in', async () => {
    const h = setup();
    h.service.recoverRun.mockResolvedValue(completed);
    h.rerender({ ...h.options, waiting: false, runId: undefined, companion: { owner: 'one', personalize: true } });
    await waitFor(() => expect(h.send).toHaveBeenCalledWith(undefined));
  });
  it('delivers once after the originating Run completes and keeps the initial Run intact', async () => {
    const h = setup();
    expect(h.result.current.queued).toBe(true);
    expect(h.service.recoverRun).not.toHaveBeenCalled();
    h.service.recoverRun.mockResolvedValue(completed);
    h.rerender({ ...h.options, waiting: false, runId: undefined });
    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
    expect(h.result.current.queued).toBe(false);
  });
  it.each([{ scope: 'other-owner' }, { text: 'edited' }, { runId: 'replacement' }, { eligible: false }])(
    'withdraws the queue when its scope or draft changes', change => {
      const h = setup();
      h.rerender({ ...h.options, ...change });
      expect(h.result.current.queued).toBe(false);
      expect(h.send).not.toHaveBeenCalled();
    });
  it.each(['failed', 'cancelled', 'running'] as const)('keeps the draft unsent for %s', async finalStatus => {
    const h = setup();
    h.service.recoverRun.mockResolvedValue({ ...completed, finalStatus });
    h.rerender({ ...h.options, waiting: false, runId: undefined });
    await waitFor(() => expect(h.result.current.queued).toBe(false));
    expect(h.send).not.toHaveBeenCalled();
  });
  it('honors withdrawal while checking the original Run', async () => {
    const h = setup();
    let done!: (value: RecoverRunResponse) => void;
    h.service.recoverRun.mockImplementation(() => new Promise(resolve => { done = resolve; }));
    h.rerender({ ...h.options, waiting: false, runId: undefined });
    act(() => h.result.current.cancel());
    await act(async () => done(completed));
    expect(h.send).not.toHaveBeenCalled();
  });
});
