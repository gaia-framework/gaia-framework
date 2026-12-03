import type { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';
import { describe, expect, it, vi } from 'vitest';
import { SubagentsService } from './SubagentsService';
import { ApiClientError } from '@gaia-framework/browser-sdk';

const createScenario = (approvalRequestId: string | undefined) => {
  const runs = {
    listRuns: vi.fn(), getRun: vi.fn(),
    getRunRecovery: vi.fn().mockResolvedValue({ pendingApproval: approvalRequestId ? { approvalRequestId, status: 'pending' } : null }),
    approveRunApproval: vi.fn(), rejectRunApproval: vi.fn(), cancelRun: vi.fn(),
  };
  const subagents = { listSubagents: vi.fn(), listRuns: vi.fn(), getSubagent: vi.fn(), createRun: vi.fn() };
  const conversations = { getConversationById: vi.fn().mockResolvedValue({ id: 'chat', delegation: { enabled: true } }) };
  const assistants = { getAssistant: vi.fn() };
  const service = new SubagentsService({ runs, subagents, conversations, assistants } as unknown as GaiaFrameworkClient);
  return { runs, subagents, conversations, assistants, service };
};

describe('SubagentsService', () => {
  it.each([400, 413, 422])('permits a corrected assignment after definitive HTTP %s rejection', async status => {
    const { service, subagents } = createScenario(undefined);
    subagents.createRun.mockRejectedValueOnce(new ApiClientError('Invalid assignment', { status })).mockResolvedValue({ id: 'corrected' });

    await expect(service.followUp('worker', [{ type: 'text', text: 'Invalid assignment' }], 'rejected-key', 'parent')).rejects.toThrow('Invalid assignment');
    expect(service.getPendingFollowUp('worker')).toBeUndefined();
    await service.followUp('worker', [{ type: 'text', text: 'Corrected assignment' }], 'corrected-key', 'parent');
    expect(subagents.createRun.mock.calls[1][2]).toEqual({ idempotencyKey: 'corrected-key' });
  });

  it('keeps an uncertain original assignment when a different draft is attempted', async () => {
    const { service, subagents } = createScenario(undefined);
    subagents.createRun.mockRejectedValueOnce(new Error('Response lost')).mockResolvedValue({ id: 'original' });
    const original = [{ type: 'text' as const, text: 'Original assignment' }];

    await expect(service.followUp('worker', original, 'original-key', 'parent')).rejects.toThrow('Response lost');
    await expect(service.followUp('worker', [{ type: 'text', text: 'Different assignment' }], 'different-key', 'parent')).rejects.toThrow('Retry the original assignment');
    expect(subagents.createRun).toHaveBeenCalledTimes(1);
    await service.followUp('worker', original, 'retyped-original-key', 'parent');
    expect(subagents.createRun.mock.calls[1][2]).toEqual({ idempotencyKey: 'original-key' });
  });

  it('reuses an uncertain operation across inspector recreation and permits a new acknowledged assignment', async () => {
    const { service, subagents } = createScenario(undefined);
    subagents.createRun.mockRejectedValueOnce(new Error('Response lost')).mockResolvedValue({ id: 'admitted' });
    const content = [{ type: 'text' as const, text: 'Continue investigating' }];

    await expect(service.followUp('worker', content, 'original-key', 'parent')).rejects.toThrow('Response lost');
    expect(service.getPendingFollowUp('worker')).toMatchObject({ text: 'Continue investigating', key: 'original-key' });
    await service.followUp('worker', content, 'reopened-view-key', 'parent');
    expect(subagents.createRun.mock.calls[1][2]).toEqual({ idempotencyKey: 'original-key' });
    expect(service.getPendingFollowUp('worker')).toBeUndefined();

    await service.followUp('worker', content, 'deliberate-new-assignment', 'parent');
    expect(subagents.createRun.mock.calls[2][2]).toEqual({ idempotencyKey: 'deliberate-new-assignment' });
  });

  it('keeps an uncertain assignment bound to its original parent task', async () => {
    const { service, subagents } = createScenario(undefined);
    subagents.createRun.mockRejectedValueOnce(new Error('Response lost')).mockResolvedValue({ id: 'accepted' });
    const content = [{ type: 'text' as const, text: 'Continue' }];
    await expect(service.followUp('worker', content, 'key', 'old-parent')).rejects.toThrow('Response lost');
    await expect(service.followUp('worker', content, 'new-key', 'new-parent')).rejects.toThrow('Retry the original assignment');
    expect(subagents.createRun).toHaveBeenCalledExactlyOnceWith('worker', { content, parentRunId: 'old-parent' }, { idempotencyKey: 'key' });
    await service.followUp('worker', content, 'retry-key', 'old-parent');
    await service.followUp('worker', content, 'next-key', 'new-parent');
    expect(subagents.createRun).toHaveBeenLastCalledWith('worker', { content, parentRunId: 'new-parent' }, { idempotencyKey: 'next-key' });
  });

  it.each(['accepted', 'parent_run_closed', 'subagent_parent_closed'])('retains the original identity until recovery is acknowledged after its parent changes: %s', async outcome => {
    const { service, subagents } = createScenario(undefined);
    subagents.createRun.mockRejectedValueOnce(new Error('Response lost'));
    const content = [{ type: 'text' as const, text: 'Continue' }];
    await expect(service.followUp('worker', content, 'key', 'old-parent')).rejects.toThrow('Response lost');
    if (outcome === 'accepted') {
      subagents.createRun.mockResolvedValue({ id: 'already-admitted' });
      expect(await service.recoverPendingFollowUp('worker')).toEqual({ id: 'already-admitted' });
    } else {
      subagents.createRun.mockRejectedValue(new ApiClientError('Parent is complete', { status: 409, code: outcome }));
      await expect(service.recoverPendingFollowUp('worker')).rejects.toThrow('Parent is complete');
    }
    expect(subagents.createRun).toHaveBeenLastCalledWith('worker', { content, parentRunId: 'old-parent' }, { idempotencyKey: 'key' });
    if (outcome === 'accepted') expect(service.getPendingFollowUp('worker')).toBeUndefined();
    else expect(service.getPendingFollowUp('worker')).toMatchObject({ key: 'key', parentRunId: 'old-parent', content });
  });

  it('keeps an idempotency conflict uncertain and bound to the original request', async () => {
    const { service, subagents } = createScenario(undefined);
    subagents.createRun.mockRejectedValue(new ApiClientError('Conflict', { status: 409, code: 'idempotency_conflict' }));
    await expect(service.followUp('worker', [{ type: 'text', text: 'Original' }], 'key', 'parent')).rejects.toThrow('Conflict');
    expect(service.getPendingFollowUp('worker')).toMatchObject({ parentRunId: 'parent', key: 'key', text: 'Original' });
  });

  it('refreshes durable progress when the child emits a report event', async () => {
    const { service, runs } = createScenario(undefined);
    const streamRunEvents = vi.fn().mockImplementation(async (_id, handlers) => {
      handlers.onEvent('subagent.progress', { subagentId: 'worker', report: { id: 'report-1' } });
    });
    Object.assign(runs, { streamRunEvents });
    const changed = vi.fn();
    const controller = new AbortController();
    await service.watchRun('child', 3, changed, controller.signal);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(streamRunEvents).toHaveBeenCalledWith('child', expect.any(Object), { after: 3, signal: controller.signal });
  });

  it('rechecks the worker and cancels only the displayed current Run', async () => {
    const { service, runs, subagents } = createScenario(undefined);
    subagents.getSubagent.mockResolvedValue({ currentRunId: 'displayed-run' });
    await service.stopCurrentWork('worker', 'displayed-run');
    expect(subagents.getSubagent).toHaveBeenCalledWith('worker');
    expect(runs.cancelRun).toHaveBeenCalledExactlyOnceWith('displayed-run');
  });

  it.each(['new-run', undefined])('does not cancel when current work changed to %s', async currentRunId => {
    const { service, runs, subagents } = createScenario(undefined);
    subagents.getSubagent.mockResolvedValue({ currentRunId });
    await expect(service.stopCurrentWork('worker', 'displayed-run')).rejects.toThrow('current work changed');
    expect(runs.cancelRun).not.toHaveBeenCalled();
  });

  it('discovers and rechecks an externally created active root before it has workers', async () => {
    const { service, runs } = createScenario(undefined);
    const active = { id: 'native-parent', conversationId: 'chat', status: 'running' };
    runs.listRuns.mockResolvedValue([
      { id: 'foreign', conversationId: 'other', status: 'running' },
      { id: 'child', conversationId: 'chat', status: 'running', parentRunId: 'root' },
      { id: 'completed-local', conversationId: 'chat', status: 'completed' }, active,
    ]);
    runs.getRun.mockResolvedValue(active);
    const signal = new AbortController().signal;
    expect(await service.findActiveParentRun('chat', 'completed-local', signal)).toEqual(active);
    expect(runs.listRuns).toHaveBeenCalledWith('chat', { limit: 200, signal });
    expect(runs.getRun).toHaveBeenCalledExactlyOnceWith('native-parent', { signal });
  });

  it.each([
    { status: 'completed' }, { status: 'cancelled' }, { status: 'failed' },
    { statusDetail: 'cancelling' }, { cancelRequestedAt: '2026-10-21T20:00:00Z' },
    { completedAt: '2026-10-21T20:00:00Z' }, { conversationId: 'foreign' },
    { parentRunId: 'parent' }, { subagentId: 'worker' }, { id: 'unexpected-id' },
  ])('never retains stale candidate authority after its canonical recheck changes: %j', async changed => {
    const { service, runs } = createScenario(undefined);
    const candidate = { id: 'active', conversationId: 'chat', status: 'running' };
    runs.listRuns.mockResolvedValue([candidate]);
    runs.getRun.mockResolvedValue({ ...candidate, ...changed });
    expect(await service.findActiveParentRun('chat', 'active')).toBeUndefined();
  });

  it.each([
    { delegation: { enabled: false }, assistantId: 'assistant' },
    {},
    { id: 'foreign', delegation: { enabled: true } },
  ])('does not grant an ordinary active task follow-up authority without current delegation: %j', async policy => {
    const { service, runs, conversations, assistants } = createScenario(undefined);
    runs.listRuns.mockResolvedValue([{ id: 'active', conversationId: 'chat', status: 'running' }]);
    conversations.getConversationById.mockResolvedValue({ id: 'chat', ...policy });
    expect(await service.findActiveParentRun('chat')).toBeUndefined();
    expect(assistants.getAssistant).not.toHaveBeenCalled();
    expect(runs.getRun).not.toHaveBeenCalled();
  });

  it.each([true, false])('resolves inherited assistant delegation before the final active Run recheck: %s', async enabled => {
    const { service, runs, conversations, assistants } = createScenario(undefined);
    const active = { id: 'active', conversationId: 'chat', status: 'running' };
    runs.listRuns.mockResolvedValue([active]);
    runs.getRun.mockResolvedValue(active);
    conversations.getConversationById.mockResolvedValue({ id: 'chat', assistantId: 'assistant' });
    assistants.getAssistant.mockResolvedValue({ id: 'assistant', delegation: { enabled } });
    const signal = new AbortController().signal;
    expect(await service.findActiveParentRun('chat', undefined, signal)).toEqual(enabled ? active : undefined);
    expect(assistants.getAssistant).toHaveBeenCalledExactlyOnceWith('assistant', { signal });
    expect(runs.getRun).toHaveBeenCalledTimes(enabled ? 1 : 0);
  });

  it('recovers canonical parent identities with one bounded conversation Run query', async () => {
    const { service, runs, subagents } = createScenario(undefined);
    runs.listRuns.mockResolvedValue([
      { id: 'parent', conversationId: 'chat', resultMessageId: 'saved-answer' },
      { id: 'child', conversationId: 'chat', subagentId: 'worker' },
      { id: 'other', conversationId: 'another-chat' },
    ]);
    const controller = new AbortController();

    expect(await service.listParentRuns('chat', controller.signal)).toEqual([
      { id: 'parent', conversationId: 'chat', resultMessageId: 'saved-answer' },
    ]);
    expect(runs.listRuns).toHaveBeenCalledWith('chat', { limit: 200, hasSubagents: true, signal: controller.signal });
    expect(subagents.listSubagents).not.toHaveBeenCalled();
  });

  it('does not submit a stale approval after the child advances to another checkpoint', async () => {
    const { service, runs } = createScenario('approval-next');
    await expect(service.decideApproval('child-run', 'approval-old', 'approve')).rejects.toThrow('approval has changed');
    expect(runs.getRunRecovery).toHaveBeenCalledWith('child-run');
    expect(runs.approveRunApproval).not.toHaveBeenCalled();
    expect(runs.rejectRunApproval).not.toHaveBeenCalled();
  });

  it('uses the child run and matching approval IDs for the decision', async () => {
    const { service, runs } = createScenario('approval-current');
    await service.decideApproval('child-run', 'approval-current', 'approve');
    expect(runs.approveRunApproval).toHaveBeenCalledWith('child-run', 'approval-current');
  });

  it.each(['approve', 'reject'] as const)('retains acknowledged %s decisions across inspection and rejects opposite retries', async decision => {
    const { service, runs } = createScenario('approval-current');
    const receipt = await service.decideApproval('child-run', 'approval-current', decision, ['ti_canonical']);
    expect(service.getApprovalReceipt('child-run', 'approval-current')).toEqual(receipt);
    expect(service.getApprovalReceipt('another-run', 'approval-current')).toBeUndefined();
    expect(await service.decideApproval('child-run', 'approval-current', decision)).toBe(receipt);
    expect(runs.approveRunApproval.mock.calls.length + runs.rejectRunApproval.mock.calls.length).toBe(1);
    await expect(service.decideApproval('child-run', 'approval-current', decision === 'approve' ? 'reject' : 'approve'))
      .rejects.toThrow('already recorded');
    expect(createScenario('approval-current').service.getApprovalReceipt('child-run')).toBeUndefined();
  });

  it('retains no receipt for an uncertain decision and still permits a new request', async () => {
    const { service, runs } = createScenario('approval-current');
    runs.approveRunApproval.mockRejectedValueOnce(new Error('Response lost'));
    await expect(service.decideApproval('child-run', 'approval-current', 'approve')).rejects.toThrow('Response lost');
    expect(service.getApprovalReceipt('child-run')).toBeUndefined();
    await service.decideApproval('child-run', 'approval-current', 'approve');
    runs.getRunRecovery.mockResolvedValue({ pendingApproval: { approvalRequestId: 'next-request', status: 'pending' } });
    await service.decideApproval('child-run', 'next-request', 'reject');
    expect(service.getApprovalReceipt('child-run', 'approval-current')?.decision).toBe('approve');
    expect(service.getApprovalReceipt('child-run', 'next-request')?.decision).toBe('reject');
  });

  it('reconciles acknowledged overview badges against the exact current request without hiding a new approval', async () => {
    const { service, runs, subagents } = createScenario('approval-current');
    await service.decideApproval('child-run', 'approval-current', 'approve');
    const waiting = { id: 'worker', currentRunId: 'child-run', currentRunStatus: 'running', currentRunStatusDetail: 'waiting_for_approval' };
    const untouched = { ...waiting, id: 'other', currentRunId: 'other-run' };
    subagents.listSubagents.mockResolvedValue({ subagents: [waiting, untouched] });
    runs.getRunRecovery.mockResolvedValue({ runId: 'child-run', status: 'running', statusDetail: 'waiting_for_approval',
      pendingApproval: { approvalRequestId: 'approval-current', status: 'pending' } });
    runs.getRunRecovery.mockClear();

    expect(await service.listSubagents('parent')).toEqual([{ ...waiting, currentRunStatusDetail: undefined }, untouched]);
    expect(runs.getRunRecovery).toHaveBeenCalledExactlyOnceWith('child-run', { signal: undefined });
    expect(waiting.currentRunStatusDetail).toBe('waiting_for_approval');

    runs.getRunRecovery.mockResolvedValue({ runId: 'child-run', status: 'running', statusDetail: 'waiting_for_approval',
      pendingApproval: { approvalRequestId: 'approval-next', status: 'pending' } });
    expect((await service.listSubagents('parent'))[0].currentRunStatusDetail).toBe('waiting_for_approval');
    runs.getRunRecovery.mockRejectedValue(new Error('Offline'));
    expect(await service.listSubagents('parent')).toEqual([waiting, untouched]);
  });

  it('loads all durable subagent pages without dropping the continuation', async () => {
    const { service, subagents } = createScenario(undefined);
    subagents.listSubagents.mockResolvedValueOnce({ subagents: [{ id: 'one' }], nextCursor: 'cursor-1' })
      .mockResolvedValueOnce({ subagents: [{ id: 'two' }] });
    const controller = new AbortController();
    expect(await service.listSubagents('parent-run', controller.signal)).toEqual([{ id: 'one' }, { id: 'two' }]);
    expect(subagents.listSubagents).toHaveBeenLastCalledWith('parent-run', { cursor: 'cursor-1', limit: 100, signal: controller.signal });
  });
});
