import { describe, expect, it } from 'vitest';
import type { ToolInvocationContentItem } from '../types';
import { applyAcknowledgedToolApproval, getApprovalToolInvocationIds, mergeToolInvocation } from './toolInvocationState';
import type { ChatMessage } from '../types';

const item: ToolInvocationContentItem = {
  type: 'tool_invocation', toolInvocationId: 'tool-1', contentItemId: 'content-1',
  toolId: 'email', functionName: 'send_email', status: 'requires_approval',
  displayArguments: { value: { to: 'example@example.com' }, redactions: [], collapsed: [] },
};
const pendingApproval: NonNullable<ToolInvocationContentItem['pendingApproval']> = {
  approvalRequestId: 'approval-1', checkpointId: 'checkpoint-1', summary: 'Approve email',
  status: 'pending', createdAt: '2026-09-07T00:00:00Z', gatedToolCalls: [],
};

describe('monotonic tool invocation merge', () => {
  it('captures only the submitted approval tool identities, including untagged current-turn history', () => {
    const messages: ChatMessage[] = [
      { role: 'assistant', content: [{ ...item, toolInvocationId: 'old' }] },
      { role: 'user', content: [{ type: 'text', text: 'Send' }] },
      { role: 'assistant', content: [item] },
      { role: 'assistant', runId: 'other-run', content: [{ ...item, toolInvocationId: 'other-run' }] },
      { role: 'assistant', runId: 'run-1', content: [{ ...item, toolInvocationId: 'other-approval',
        pendingApproval: { ...pendingApproval, approvalRequestId: 'approval-2' } }] },
    ];
    expect(getApprovalToolInvocationIds(messages, 'run-1', 'approval-1')).toEqual(new Set(['tool-1']));
  });

  it.each(['approve', 'reject'] as const)('overlays an acknowledged %s in place without changing later approvals or progressed rows', decision => {
    const messages: ChatMessage[] = [{ role: 'assistant', id: 'original', renderKey: 'stable', content: [
      { ...item, pendingApproval },
      { ...item, toolInvocationId: 'later', pendingApproval: { ...pendingApproval, approvalRequestId: 'approval-2' } },
      { ...item, toolInvocationId: 'terminal', status: 'completed' },
    ] }];
    const next = applyAcknowledgedToolApproval(messages, new Set(['tool-1', 'later', 'terminal']), 'approval-1', decision);
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ id: 'original', renderKey: 'stable' });
    expect(next[0].content[0]).toEqual({ ...item, status: decision === 'approve' ? 'approved' : 'rejected' });
    expect(next[0].content.slice(1)).toEqual(messages[0].content.slice(1));
    expect(messages[0].content[0]).toHaveProperty('pendingApproval', pendingApproval);
  });

  it.each(['approved', 'executing', 'completed', 'failed', 'rejected', 'denied', 'cancelled'] as const)(
    'removes obsolete approval data on sparse progression to %s and on late replay', status => {
      const original = { ...item, pendingApproval };
      const progressed = mergeToolInvocation(original, { ...item, status });
      expect(progressed).not.toHaveProperty('pendingApproval');
      expect(progressed).toMatchObject({ ...item, status });
      expect(original.pendingApproval).toBe(pendingApproval);
      expect(mergeToolInvocation(progressed, { ...original, status })).not.toHaveProperty('pendingApproval');
      expect(mergeToolInvocation(progressed, original)).not.toHaveProperty('pendingApproval');
    },
  );

  it.each(['started', 'requires_approval', 'approved'] as const)('settles unclaimed %s tools as cancelled', status => {
    const current = {
      ...item,
      status,
      pendingApproval
    };
    const settled = mergeToolInvocation(current, {
      ...item,
      status: 'cancelled',
      displayArguments: undefined
    });

    expect(settled).toMatchObject({
      ...item,
      status: 'cancelled'
    });
    expect(settled).not.toHaveProperty('pendingApproval');
    expect(mergeToolInvocation(settled, current)).toBe(settled);
  });

  it('preserves approval data only while the merged status requires approval', () => {
    const original = { ...item, pendingApproval };
    expect(mergeToolInvocation(original, item).pendingApproval).toBe(pendingApproval);
    const completed = { ...original, status: 'completed' as const };
    const replay = mergeToolInvocation(completed, original);
    expect(replay.status).toBe('completed');
    expect(replay).not.toHaveProperty('pendingApproval');
    expect(completed.pendingApproval).toBe(pendingApproval);
    expect(mergeToolInvocation({ ...original, status: 'started' }, { ...item, status: 'started' }))
      .not.toHaveProperty('pendingApproval');
  });

  it('keeps display fields through sparse transitions and same-status enrichment', () => {
    let current = item;
    for (const status of ['approved', 'executing', 'completed'] as const) {
      current = mergeToolInvocation(current, { ...item, displayArguments: undefined, status });
      expect(current).toMatchObject({ ...item, status });
    }
    const displayResult = { value: { sent: true }, redactions: [], collapsed: [] };
    expect(mergeToolInvocation(current, { ...item, status: 'completed', displayResult }))
      .toMatchObject({ ...current, displayResult });
  });

  it.each([
    ['executing', 'cancelled'], ['completed', 'cancelled'], ['failed', 'cancelled'],
    ['rejected', 'cancelled'], ['denied', 'cancelled'], ['cancelled', 'executing'],
    ['cancelled', 'completed'], ['cancelled', 'requires_approval'],
    ['approved', 'requires_approval'], ['executing', 'approved'], ['executing', 'started'],
    ['completed', 'failed'], ['failed', 'completed'], ['rejected', 'executing'], ['denied', 'approved'],
    ['approved', 'rejected'], ['approved', 'denied'], ['executing', 'rejected'], ['executing', 'denied'],
  ] as const)('ignores %s -> %s including conflicting payloads', (status, lateStatus) => {
    const current = { ...item, status };
    expect(mergeToolInvocation(current, { ...item, status: lateStatus, functionName: 'wrong' })).toBe(current);
  });
});
