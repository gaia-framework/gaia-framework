import { ApiClientError, type GaiaFrameworkClient } from '@gaia-framework/browser-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SubagentsService } from './SubagentsService';

const content = [{ type: 'text' as const, text: 'Continue the original investigation' }];
const scope = { endpoint: 'https://example.test/api', userId: 'user-a' };
const createRun = vi.fn();
const client = { subagents: { createRun } } as unknown as GaiaFrameworkClient;
const recreate = (binding = scope) => new SubagentsService(client, binding);

describe('Subagent follow-up recovery after a page reload', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    createRun.mockReset();
  });

  it('replays the original admitted request and key after its response is lost and the service is recreated', async () => {
    createRun.mockRejectedValueOnce(new Error('Response lost')).mockResolvedValue({ id: 'already-admitted' });
    await expect(recreate().followUp('worker', content, 'original-key', 'original-parent')).rejects.toThrow('Response lost');

    const restored = recreate();
    expect(restored.getPendingFollowUp('worker')).toMatchObject({
      key: 'original-key', parentRunId: 'original-parent', content,
    });
    await expect(restored.followUp('worker', content, 'new-key', 'new-parent')).rejects.toThrow('Retry the original assignment');
    expect(await restored.recoverPendingFollowUp('worker')).toEqual({ id: 'already-admitted' });
    expect(createRun).toHaveBeenLastCalledWith('worker', { content, parentRunId: 'original-parent' }, { idempotencyKey: 'original-key' });
    expect(recreate().getPendingFollowUp('worker')).toBeUndefined();

    await recreate().followUp('worker', content, 'deliberate-new-key', 'new-parent');
    expect(createRun).toHaveBeenLastCalledWith('worker', { content, parentRunId: 'new-parent' }, { idempotencyKey: 'deliberate-new-key' });
  });

  it('saves the request before admission so a reload during the request retains its exact snapshot', async () => {
    let acknowledge: ((value: { id: string }) => void) | undefined;
    createRun.mockImplementation(() => {
      const saved = JSON.parse(window.sessionStorage.getItem(window.sessionStorage.key(0)!)!);
      expect(saved.dispatchReceipt).toEqual(expect.any(String));
      expect(saved.operation.key).toBe('in-flight-key');
      return new Promise(resolve => { acknowledge = resolve; });
    });
    const draft = [{ type: 'text' as const, text: 'Original snapshot' }];
    const response = recreate().followUp('worker', draft, 'in-flight-key', 'parent');
    draft[0].text = 'Edited after admission';

    expect(recreate().getPendingFollowUp('worker')).toMatchObject({
      key: 'in-flight-key', content: [{ type: 'text', text: 'Original snapshot' }],
    });
    expect(createRun.mock.calls[0][1].content).toEqual([{ type: 'text', text: 'Original snapshot' }]);
    acknowledge?.({ id: 'accepted' });
    await response;
  });

  it('isolates saved requests by authenticated user, backend and worker', async () => {
    createRun.mockRejectedValue(new Error('Response lost'));
    await expect(recreate().followUp('worker', content, 'original-key', 'parent')).rejects.toThrow('Response lost');

    for (const restored of [recreate({ ...scope, userId: 'user-b' }), recreate({ ...scope, endpoint: 'https://other.test/api' })]) {
      expect(restored.getPendingFollowUp('worker')).toBeUndefined();
      expect(await restored.recoverPendingFollowUp('worker')).toBeUndefined();
    }
    expect(recreate().getPendingFollowUp('other-worker')).toBeUndefined();
    expect(createRun).toHaveBeenCalledTimes(1);
    expect(recreate().getPendingFollowUp('worker')?.key).toBe('original-key');
  });

  it.each([
    { status: 422, code: 'invalid_request', retained: false },
    { status: 409, code: 'parent_run_closed', retained: false },
    { status: 409, code: 'idempotency_conflict', retained: true },
    { status: 503, code: 'temporarily_unavailable', retained: true },
  ])('retains only uncertain outcomes across reload: $code', async ({ status, code, retained }) => {
    createRun.mockRejectedValue(new ApiClientError('Rejected', { status, code }));
    await expect(recreate().followUp('worker', content, 'key', 'parent')).rejects.toThrow('Rejected');
    expect(Boolean(recreate().getPendingFollowUp('worker'))).toBe(retained);
  });

  it('blocks admission when storage cannot preserve the request', async () => {
    const save = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('Quota exceeded'); });
    await expect(recreate().followUp('worker', content, 'key', 'parent')).rejects.toThrow('Allow session storage');
    expect(createRun).not.toHaveBeenCalled();
    save.mockRestore();
    expect(recreate().getPendingFollowUp('worker')).toBeUndefined();
  });

  it('retains the original key when acknowledged admission cannot clear its saved request', async () => {
    createRun.mockResolvedValue({ id: 'admitted' });
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error('Storage unavailable'); });
    await expect(recreate().followUp('worker', content, 'original-key', 'parent')).rejects.toThrow('Storage unavailable');
    remove.mockRestore();

    const restored = recreate();
    expect(restored.getPendingFollowUp('worker')?.key).toBe('original-key');
    await restored.followUp('worker', content, 'new-key', 'parent');
    expect(createRun).toHaveBeenLastCalledWith('worker', { content, parentRunId: 'parent' }, { idempotencyKey: 'original-key' });
    expect(recreate().getPendingFollowUp('worker')).toBeUndefined();
  });

  it('keeps malformed saved state from being replayed or overwritten by a new request', async () => {
    createRun.mockRejectedValue(new Error('Response lost'));
    await expect(recreate().followUp('worker', content, 'original-key', 'parent')).rejects.toThrow('Response lost');
    const key = window.sessionStorage.key(0)!;
    const saved = JSON.parse(window.sessionStorage.getItem(key)!);
    saved.operation.parentRunId = 'changed-parent';
    window.sessionStorage.setItem(key, JSON.stringify(saved));

    const restored = recreate();
    expect(restored.getPendingFollowUp('worker')).toBeUndefined();
    await expect(restored.recoverPendingFollowUp('worker')).rejects.toThrow('Allow session storage');
    await expect(restored.followUp('worker', content, 'new-key', 'parent')).rejects.toThrow('Allow session storage');
    expect(createRun).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(key)).toContain('changed-parent');
  });

  it('does not remove a newer saved request when an older service receives its late response', async () => {
    let acknowledge: ((value: { id: string }) => void) | undefined;
    createRun.mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve; }))
      .mockResolvedValueOnce({ id: 'original' }).mockRejectedValueOnce(new Error('New response lost'));
    const original = recreate().followUp('worker', content, 'old-key', 'parent');
    await recreate().recoverPendingFollowUp('worker');
    await expect(recreate().followUp('worker', content, 'new-key', 'parent')).rejects.toThrow('New response lost');
    acknowledge?.({ id: 'original' });
    await original;
    expect(recreate().getPendingFollowUp('worker')?.key).toBe('new-key');
  });

  it.each([401, 403, 404, 422, 409])('retains an uncertain original request when replay receives HTTP %s', async status => {
    const admitted = new Map<string, { id: string }>();
    let calls = 0;
    createRun.mockImplementation(async (_id, _request, options) => {
      calls += 1;
      if (calls === 2) throw new ApiClientError('Replay unavailable', { status, code: 'parent_run_closed' });
      if (!admitted.has(options.idempotencyKey)) admitted.set(options.idempotencyKey, { id: `child-${admitted.size + 1}` });
      if (calls === 1) throw new Error('Response lost after admission');
      return admitted.get(options.idempotencyKey);
    });
    await expect(recreate().followUp('worker', content, 'original-key', 'original-parent')).rejects.toThrow('Response lost');
    await expect(recreate().recoverPendingFollowUp('worker')).rejects.toThrow('Replay unavailable');

    const restored = recreate();
    expect(restored.getPendingFollowUp('worker')).toMatchObject({ key: 'original-key', parentRunId: 'original-parent', content });
    expect(await restored.recoverPendingFollowUp('worker')).toEqual({ id: 'child-1' });
    expect(admitted.size).toBe(1);
    expect(createRun).toHaveBeenLastCalledWith('worker', { content, parentRunId: 'original-parent' }, { idempotencyKey: 'original-key' });
    expect(recreate().getPendingFollowUp('worker')).toBeUndefined();
  });

  it('retains a newer recovery attempt when the first request receives a late definitive rejection', async () => {
    let rejectFirst!: (error: unknown) => void;
    let rejectReplay!: (error: unknown) => void;
    createRun.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectReplay = reject; }));
    const first = recreate().followUp('worker', content, 'original-key', 'parent');
    const firstRejected = expect(first).rejects.toThrow('Expired session');
    const replay = recreate().recoverPendingFollowUp('worker');
    const replayRejected = expect(replay).rejects.toThrow('Response lost after replay admission');

    rejectFirst(new ApiClientError('Expired session', { status: 401 }));
    await firstRejected;
    rejectReplay(new Error('Response lost after replay admission'));
    await replayRejected;

    expect(recreate().getPendingFollowUp('worker')).toMatchObject({ key: 'original-key', parentRunId: 'parent', content });
  });

  it('restores a legacy saved request without a dispatch receipt and retains it after replay denial', async () => {
    createRun.mockRejectedValueOnce(new Error('Response lost'))
      .mockRejectedValueOnce(new ApiClientError('Sign in required', { status: 401 }))
      .mockResolvedValueOnce({ id: 'original-child' });
    await expect(recreate().followUp('worker', content, 'legacy-key', 'parent')).rejects.toThrow('Response lost');
    const storageKey = window.sessionStorage.key(0)!;
    const saved = JSON.parse(window.sessionStorage.getItem(storageKey)!);
    delete saved.dispatchReceipt;
    window.sessionStorage.setItem(storageKey, JSON.stringify(saved));

    await expect(recreate().recoverPendingFollowUp('worker')).rejects.toThrow('Sign in required');
    expect(recreate().getPendingFollowUp('worker')).toMatchObject({ key: 'legacy-key', parentRunId: 'parent', content });
    expect(await recreate().recoverPendingFollowUp('worker')).toEqual({ id: 'original-child' });
    expect(recreate().getPendingFollowUp('worker')).toBeUndefined();
    expect(createRun.mock.calls.map(call => call[2].idempotencyKey)).toEqual(['legacy-key', 'legacy-key', 'legacy-key']);
  });

  it('allows a matching acknowledgment to clear the saved original while a same-key replay is in flight', async () => {
    let acknowledgeFirst!: (value: { id: string }) => void;
    let rejectReplay!: (error: unknown) => void;
    createRun.mockImplementationOnce(() => new Promise(resolve => { acknowledgeFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectReplay = reject; }));
    const first = recreate().followUp('worker', content, 'original-key', 'parent');
    const replay = recreate().recoverPendingFollowUp('worker');
    const replayRejected = expect(replay).rejects.toThrow('Replay response lost');

    acknowledgeFirst({ id: 'acknowledged-child' });
    expect(await first).toEqual({ id: 'acknowledged-child' });
    rejectReplay(new Error('Replay response lost'));
    await replayRejected;

    expect(recreate().getPendingFollowUp('worker')).toBeUndefined();
  });
});
