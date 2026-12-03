import type { ChatMessage } from '../../../types';
import { describe, expect, it } from 'vitest';
import type { RunRecoveryResponse, SubagentDto } from '@gaia-framework/browser-sdk';
import { retainSubagentName, subagentActivity, subagentAge, subagentApprovalToolIdentities, subagentAssignment, subagentRunElapsed, subagentInspectionActivity, subagentTask, subagentTaskTitle, subagentTranscript, subagentRetentionNote } from './subagentPresentation';

const worker = { state: 'open', task: 'Review authentication', createdAt: '2026-10-20T12:00:00Z' } as SubagentDto;

describe('subagent activity presentation', () => {
  it('explains a budget pause in both the overview and fresher inspector snapshot', () => {
    const paused = {
      ...worker,
      currentRunId: 'run',
      currentRunStatus: 'running' as const,
      currentRunStatusDetail: 'waiting_for_budget'
    };
    const expected = {
      label: 'Paused for budget',
      tone: 'warning',
      update: 'Saved work is retained. Review and extend the budget, then resume this Run.'
    };

    expect(subagentActivity(paused)).toEqual(expected);
    const recovery = { runId: 'run', status: 'running', statusDetail: 'waiting_for_budget' } as RunRecoveryResponse;

    expect(subagentInspectionActivity({ ...paused, currentRunStatusDetail: undefined }, recovery)).toEqual(expected);
  });

  it.each([['completed', 'Completed'], ['failed', 'Needs attention'], ['cancelled', 'Stopped']] as const)('keeps terminal %s authoritative over a stale budget pause', (status, label) => {
    const stale = {
      ...worker,
      currentRunId: 'run',
      currentRunStatus: status,
      currentRunStatusDetail: 'waiting_for_budget'
    };

    expect(subagentActivity(stale).label).toBe(label);
    const recovery = { runId: 'run', status, statusDetail: 'waiting_for_budget' } as RunRecoveryResponse;

    expect(subagentInspectionActivity(stale, recovery).label).toBe(label);
  });

  it('explains retained identity independently of latest output and respects terminal work', () => {
    const retained = { ...worker, latestUpdate: 'The calculation is 391.', latestRunStatus: 'completed' as const };

    expect(subagentActivity(retained).label).toBe('Completed');
    expect(subagentRetentionNote(retained)).toBe('Available for another assignment.');
    expect(subagentRetentionNote({ ...retained, currentRunId: 'next', currentRunStatus: 'running' }))
      .toBe('Reusable after the current assignment.');
    expect(subagentRetentionNote({ ...retained, state: 'closed' })).toBe('');
  });
  it('keeps a persistent name separate from changing assignments and preserves legacy fallback', () => {
    const named = {
      ...worker,
      name: 'Authentication reviewer',
      task: 'Inspect token rotation',
      assignment: 'Original full instructions'
    };

    expect(subagentTaskTitle(named)).toBe('Authentication reviewer');
    expect(subagentTask({ ...named, task: 'Inspect refresh tests' })).toBe('Inspect refresh tests');
    expect(subagentTaskTitle({ ...named, task: 'Inspect refresh tests' })).toBe('Authentication reviewer');
    expect(subagentAssignment(named, [])).toBe('Original full instructions');
    expect(subagentTaskTitle({ ...named, name: undefined })).toBe('Inspect token rotation');
  });

  it('retains a known name for partial projections without restoring stale status or crossing worker scope', () => {
    const named = { ...worker, name: 'Authentication reviewer' };

    expect(retainSubagentName({ ...worker, state: 'closed' }, named)).toMatchObject({ name: named.name, state: 'closed' });
    expect(retainSubagentName({ ...worker, name: 'Updated server name' }, named).name).toBe('Updated server name');
    expect(retainSubagentName({ ...worker, conversationId: 'different' }, named).name).toBeUndefined();
    expect(retainSubagentName({ ...worker, id: 'different' }, named).name).toBeUndefined();
  });
  it('keeps worker lifecycle separate from current execution status', () => {
    expect(subagentActivity({ ...worker, latestRunStatus: 'cancelled' }).label).toBe('Stopped');
    expect(subagentActivity({ ...worker, state: 'closed', latestRunStatus: 'cancelled' }).label).toBe('Closed');
    expect(subagentActivity({
      ...worker,
      currentRunId: 'current',
      currentRunStatus: 'running',
      currentRunStatusDetail: 'waiting_for_approval'
    }).label).toBe('Needs approval');
    expect(subagentActivity({ ...worker, latestRunStatus: 'queued' }).label).toBe('Queued');
  });

  it.each([
    { latestRunStatus: 'running', latestRunStatusDetail: 'waiting_for_approval' },
    {
      currentRunStatus: 'running',
      currentRunStatusDetail: 'waiting_for_approval',
      latestRunStatus: 'completed'
    },
    { currentRunStatus: 'running', currentRunStatusDetail: 'waiting_for_approval' },
  ] as const)('shows detached latest Runs and stale current status without inventing active work: %j', stale => {
    expect(subagentActivity({ ...worker, ...stale }).label).toBe('latestRunStatus' in stale && stale.latestRunStatus === 'completed' ? 'Completed' : 'Ready');
  });

  it.each([['queued', 'Queued'], ['failed', 'Needs attention']] as const)('preserves detached latest %s despite stale current status', (status, label) => {
    expect(subagentActivity({
      ...worker,
      currentRunStatus: 'running',
      currentRunStatusDetail: 'waiting_for_approval',
      latestRunStatus: status
    }).label).toBe(label);
  });

  it('does not confirm a decision for a detached latest Run with a matching receipt', () => {
    const recovery = {
      runId: 'latest',
      status: 'running',
      pendingApproval: { approvalRequestId: 'approval', status: 'pending' }
    } as RunRecoveryResponse;
    const receipt = { runId: 'latest', requestId: 'approval', decision: 'approve' as const, toolIdentities: [] };

    expect(subagentInspectionActivity({ ...worker, latestRunId: 'latest', latestRunStatus: 'running' }, recovery, receipt).label).toBe('Ready');
  });

  it('uses a readable assignment and tolerates older representations', () => {
    expect(subagentTask(worker)).toBe('Review authentication');
    expect(subagentTask({ ...worker, task: undefined })).toBe('Subagent');
    expect(subagentAge('invalid')).toBe('');
    expect(subagentAge(worker.createdAt, Date.parse('2026-10-20T12:05:00Z'))).toBe('Created 5 min ago');
  });

  it('uses the bounded task preview while the canonical assignment is unavailable', () => {
    expect(subagentAssignment(worker, [])).toBe('Review authentication');
    expect(subagentAssignment(worker, [{ role: 'user', content: [{ type: 'text', text: '  ' }] }] as ChatMessage[])).toBe('Review authentication');
  });

  it('retains the complete assignment before dispatch and after closure', () => {
    const assignment = 'Inspect the queued task in full. '.repeat(40);
    const detail = { ...worker, assignment, state: 'closed' as const };

    expect(subagentAssignment(detail, [])).toBe(assignment);
    expect(subagentAssignment(detail, [{ role: 'user', content: [{ type: 'text', text: 'Later assignment' }] }] as ChatMessage[])).toBe(assignment);
  });

  it('does not carry an earlier approval into the current Run', () => {
    expect(subagentActivity({
      ...worker,
      currentRunId: 'new-run',
      currentRunStatus: 'running',
      latestRunStatus: 'completed',
      latestRunStatusDetail: 'waiting_for_approval'
    }).label).toBe('Working');
    expect(subagentActivity({
      ...worker,
      currentRunId: 'new-run',
      latestRunStatus: 'cancelled',
      latestRunStatusDetail: 'waiting_for_approval'
    }).label).toBe('Working');
  });

  it.each(['running', 'completed'] as const)('lets fresher %s recovery clear an older overview approval', status => {
    const stale = {
      ...worker,
      currentRunId: 'run',
      currentRunStatus: 'running' as const,
      currentRunStatusDetail: 'waiting_for_approval'
    };
    const recovery = { runId: 'run', status, statusDetail: null, pendingApproval: null } as RunRecoveryResponse;

    expect(subagentInspectionActivity(stale, recovery).label).toBe(status === 'running' ? 'Working' : 'Completed');
    expect(subagentInspectionActivity(stale, { ...recovery, runId: 'older-run' }).label).toBe('Needs approval');
  });

  it.each(['approve', 'reject'] as const)('projects only the acknowledged %s tools in their exact Run', decision => {
    const tool = {
      type: 'tool_invocation',
      toolInvocationId: 'call',
      status: 'requires_approval',
      functionName: 'calculator'
    };
    const messages = [
      { runId: 'old-run', role: 'assistant', content: [tool] },
      {
        runId: 'run',
        role: 'assistant',
        content: [tool, { ...tool, toolInvocationId: 'other' }, { ...tool, status: 'completed' }]
      },
    ] as ChatMessage[];
    const receipt = { runId: 'run', requestId: 'approval', toolIdentities: ['call'], decision };
    const timeline = subagentTranscript(messages, undefined, 'conversation', receipt);

    expect(timeline[0]).toBe(messages[0]);
    expect(timeline[1].content.map(item => 'status' in item ? item.status : undefined))
      .toEqual([decision === 'approve' ? 'approved' : 'rejected', 'requires_approval', 'completed']);
    expect(messages[1].content[0]).toMatchObject({ status: 'requires_approval' });
  });

  it('captures exact current Run display identities even when provider IDs differ', () => {
    const pending = {
      type: 'tool_invocation',
      toolInvocationId: 'ti_canonical',
      contentItemId: 'gaia_tool_invocation_canonical',
      status: 'requires_approval'
    };
    const messages = [{ runId: 'old', content: [pending] }, {
      runId: 'run',
      content: [pending,
        { ...pending, toolInvocationId: 'completed', status: 'completed' },
        { ...pending, toolInvocationId: 'other-request', pendingApproval: { approvalRequestId: 'other' } }]
    }] as ChatMessage[];

    expect(subagentApprovalToolIdentities(messages, 'run', 'approval')).toEqual(['ti_canonical', 'gaia_tool_invocation_canonical']);
  });

  it.each([
    ['completed', 'Completed'], ['failed', 'Needs attention'], ['cancelled', 'Stopped'],
  ] as const)('prefers terminal %s over an earlier approval detail', (status, label) => {
    expect(subagentActivity({
      ...worker, latestRunStatus: status,
      latestRunStatusDetail: 'waiting_for_approval'
    }).label).toBe(label);
  });

  it('measures each assignment Run and fixes completed duration at its actual completion', () => {
    const run = {
      status: 'completed' as const,
      createdAt: worker.createdAt,
      completedAt: '2026-10-20T12:00:07.999Z'
    };

    expect(subagentRunElapsed(run, Date.parse('2026-10-20T12:01:00Z'))).toBe('Run duration 7s');
    expect(subagentRunElapsed(run, Date.parse('2026-10-21T12:01:00Z'))).toBe('Run duration 7s');
    expect(subagentRunElapsed({ ...run, status: 'running', completedAt: null }, Date.parse('2026-10-20T12:01:20Z'))).toBe('Run duration 1m 20s');
  });

  it('does not invent Run durations from missing or invalid timestamps', () => {
    const run = { status: 'completed' as const, createdAt: worker.createdAt };

    expect(subagentRunElapsed(run)).toBe('');
    expect(subagentRunElapsed({ ...run, completedAt: 'invalid' })).toBe('');
    expect(subagentRunElapsed({ ...run, completedAt: '2026-10-20T11:59:59Z' })).toBe('');
  });

  it('updates an active assistant timeline without duplicating its persisted message', () => {
    const messages = [{
      id: 'message',
      runId: 'run',
      role: 'assistant',
      content: [{ type: 'intermediate_text', text: 'Inspecting' }]
    }] as ChatMessage[];
    const recovery = {
      runId: 'run',
      status: 'running',
      partialMessage: {
        messageId: 'message',
        contentItems: [{ type: 'intermediate_text', text: 'Inspecting authentication' }]
      }
    } as RunRecoveryResponse;

    const timeline = subagentTranscript(messages, recovery, 'conversation');

    expect(timeline).toHaveLength(1);
    expect(timeline[0].content[0]).toMatchObject({ text: 'Inspecting authentication' });
    expect(subagentTranscript(messages, { ...recovery, status: 'completed' }, 'conversation')).toBe(messages);
  });

  it.each([undefined, 'approve', 'reject'] as const)('does not regress completed saved tools through stale active recovery and %s acknowledgment', decision => {
    const completed = {
      type: 'tool_invocation',
      toolInvocationId: 'canonical',
      contentItemId: 'content',
      status: 'completed',
      displayResult: { result: 80 }
    };
    const messages = [{ id: 'saved-result', role: 'assistant', content: [completed] }] as ChatMessage[];
    const recovery = {
      runId: 'run',
      status: 'running',
      partialMessage: {
        messageId: 'saved-result',
        contentItems: [{ ...completed, status: 'requires_approval', displayResult: undefined }]
      }
    } as RunRecoveryResponse;
    const receipt = decision ? { runId: 'run', requestId: 'request', toolIdentities: ['canonical'], decision } : undefined;

    expect(subagentTranscript(messages, recovery, 'conversation', receipt)[0].content[0]).toMatchObject(completed);
    expect(messages[0].content[0]).toMatchObject(completed);
  });

  it.each(['approve', 'reject'] as const)('binds a saved terminal result without a wire Run ID before projecting %s', decision => {
    const pending = {
      type: 'tool_invocation',
      toolInvocationId: 'canonical',
      status: 'requires_approval',
      pendingApproval: { approvalRequestId: 'request' }
    };
    const messages = [{
      id: 'saved-result',
      conversationId: 'conversation',
      role: 'assistant',
      content: [pending,
        { ...pending, toolInvocationId: 'other', pendingApproval: { approvalRequestId: 'new-request' } }]
    }] as ChatMessage[];
    const receipt = { runId: 'run', requestId: 'request', toolIdentities: ['canonical'], decision };
    const recovery = {
      runId: 'run',
      conversationId: 'conversation',
      status: 'completed',
      partialMessage: { messageId: 'saved-result', contentItems: [{ type: 'text', text: 'Stale partial' }] }
    } as RunRecoveryResponse;

    const timeline = subagentTranscript(messages, recovery, 'conversation', receipt);

    expect(timeline[0].runId).toBe('run');
    expect(timeline[0].content).toEqual([
      { ...pending, status: decision === 'approve' ? 'approved' : 'rejected', pendingApproval: undefined },
      messages[0].content[1],
    ]);
    expect(messages[0].runId).toBeUndefined();
    expect(messages[0].content[0]).toMatchObject({ status: 'requires_approval' });
  });

  it.each(['completed', 'failed', 'cancelled'] as const)('binds canonical %s result identity without a partial snapshot', status => {
    const messages = [{ id: 'saved-result', role: 'assistant', content: [{ type: 'text', text: 'Saved result' }] }] as ChatMessage[];
    const recovery = { runId: 'run', conversationId: 'conversation', status, resultMessageId: 'saved-result' } as RunRecoveryResponse;

    expect(subagentTranscript(messages, recovery, 'conversation')[0]).toEqual({ ...messages[0], runId: 'run' });
    expect(messages[0].runId).toBeUndefined();
  });

  it('does not bind foreign or ambiguous saved message identities to the current worker Run', () => {
    const pending = { type: 'tool_invocation', toolInvocationId: 'canonical', status: 'requires_approval' };
    const message = { id: 'saved-result', role: 'assistant', content: [pending] };
    const recovery = {
      runId: 'run',
      conversationId: 'conversation',
      status: 'completed',
      resultMessageId: 'saved-result'
    } as RunRecoveryResponse;
    const receipt = { runId: 'run', requestId: 'request', toolIdentities: ['canonical'], decision: 'approve' as const };
    const variants = [
      [{ ...message, runId: 'foreign-run' }],
      [{ ...message, conversationId: 'foreign-conversation' }],
      [message, { ...message }],
    ] as ChatMessage[][];

    for (const messages of variants) {
      expect(subagentTranscript(messages, recovery, 'conversation', receipt)).toEqual(messages);
    }

    expect(subagentTranscript([message] as ChatMessage[], { ...recovery, conversationId: 'foreign-conversation' }, 'conversation', receipt))
      .toEqual([message]);
  });

});
