import { ApiClientError, type AgentTeamsClient, type TeamBoard, type TeamEvent } from '@gaia-framework/browser-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentTeamsService } from './AgentTeamsService';

const scope = { endpoint: 'https://example.test/api', userId: 'investigator' };
const get = vi.fn();
const events = vi.fn();
const assign = vi.fn();
const updatePreset = vi.fn();
const create = (binding = scope) => new AgentTeamsService({ get, events, assign, updatePreset } as unknown as AgentTeamsClient, binding);
const board = (sequence: number): TeamBoard => ({
  rootRunId: 'root', status: 'active', revision: sequence, sequence, objective: 'Check', notes: [], tasks: [], roles: [],
});
const signal = new AbortController().signal;
const entry = (sequence: number): TeamEvent => ({
  sequence, revision: sequence, kind: 'edit', actor: 'owner', createdAt: '2026-10-01T17:28:14Z',
});

describe('Agent Teams persistence and replay', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    sessionStorage.clear();
  });

  it('negotiates Live once per service, fails closed for unsupported servers and caches the result', async () => {
    const capabilities = vi.fn().mockRejectedValueOnce(new ApiClientError('Missing', { status: 404 }))
      .mockResolvedValue({ enabled: true, presets: [], messaging: false });
    const api = { capabilities } as unknown as AgentTeamsClient;
    const legacy = new AgentTeamsService(api);
    expect(await Promise.all([legacy.supportsLiveProtocol(), legacy.supportsLiveProtocol()])).toEqual([false, false]);
    expect(capabilities).toHaveBeenCalledOnce();
    expect(await new AgentTeamsService(api).supportsLiveProtocol()).toBe(true);
  });

  it('recovers the original request on a later page only for the same account, endpoint and root', async () => {
    assign.mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue({ childRunId: 'already-assigned' });
    const body = { expectedTaskRevision: 7, expectedBindingRevision: 2, inputs: [] };
    await expect(create().submit('first', { kind: 'assign', task: 'Q', body })).rejects.toThrow('Connection lost');
    const original = structuredClone(assign.mock.calls[0]);
    body.expectedTaskRevision++;
    expect(create().pending('later')).toBeUndefined();
    expect(create({ ...scope, userId: 'someone-else' }).pending('first')).toBeUndefined();
    expect(create({ ...scope, endpoint: 'https://other.test' }).pending('first')).toBeUndefined();
    expect(create().pending('first')).toBe('assign');
    await expect(create().submit('first', { kind: 'assign', task: 'Q', body })).rejects.toThrow('Recover the previous');
    await expect(create().recover('first')).resolves.toEqual({ childRunId: 'already-assigned' });
    expect(assign.mock.calls[1]).toEqual(original);
    expect(create().pending('first')).toBeUndefined();
  });

  it('allows a new decision after a definitive stale revision response', async () => {
    updatePreset.mockRejectedValue(new ApiClientError('Refresh', { status: 409, code: 'team_revision_conflict' }));
    await expect(create().savePreset({ kind: 'updatePreset', id: 'team', body: {
      name: 'Review', roles: [{ key: 'R', name: 'Reviewer' }], expectedRevision: 1,
    } })).rejects.toMatchObject({ status: 409 });
    expect(create().pending()).toBeUndefined();
  });

  it('deduplicates events, orders by board sequence and fetches only changes after a snapshot', async () => {
    get.mockResolvedValueOnce(board(3)).mockResolvedValue(board(4));
    events.mockResolvedValueOnce({ items: [entry(2), entry(1), entry(1)], nextCursor: 2 })
      .mockResolvedValueOnce({ items: [entry(3)] }).mockResolvedValue({ items: [entry(4)] });
    const history = await create().history('root', signal);
    expect(history.events.map(item => item.sequence)).toEqual([1, 2, 3]);
    const current = await create().history('root', signal, history);
    expect(current.events.map(item => item.sequence)).toEqual([1, 2, 3, 4]);
    expect(events.mock.calls.map(call => call[1].after)).toEqual([0, 2, 3]);
    await create().history('root', signal, current);
    expect(events).toHaveBeenCalledTimes(3);
  });

  it('refreshes authoritative state on a gap or expired cursor and rejects the wrong root', async () => {
    get.mockResolvedValue(board(4));
    events.mockResolvedValueOnce({ items: [entry(2)] }).mockRejectedValueOnce(new ApiClientError('Expired', { status: 410 }));
    expect((await create().history('root', signal)).truncated).toBe(true);
    expect((await create().history('root', signal)).truncated).toBe(true);
    expect(get).toHaveBeenCalledTimes(4);
    await expect(create().history('other', signal)).rejects.toThrow('another Run');
  });
});
