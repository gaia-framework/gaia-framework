import { describe, expect, it, vi } from 'vitest';
import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import type { RecoverRunResponse } from '../RunChatService';
import { VoiceTaskReview } from './VoiceTaskReview';

const approval: PendingRunApproval = {
  approvalRequestId: 'approval',
  checkpointId: 'checkpoint',
  summary: 'Test action',
  status: 'pending',
  createdAt: '2026-09-11T00:00:00Z',
  gatedToolCalls: [
    {
      toolName: 'test_action',
      providerCallId: 'call',
      summary: 'Use argument one',
      toolArgumentsHash: 'one'
    },
  ]
};

function snapshot(
  sequence: number,
  pending: PendingRunApproval | null = approval,
  status: 'running' | 'completed' = 'running'
): RecoverRunResponse {
  return {
    run: { id: 'run', conversationId: 'conversation', status },
    finalStatus: status,
    result: null,
    snapshot: {
      runId: 'run',
      conversationId: 'conversation',
      status,
      latestSequence: sequence,
      partialMessage: null,
      pendingApproval: pending
    }
  };
}

function setup() {
  const service = {
    recoverRun: vi.fn(async () => snapshot(10)),
    approveRunApproval: vi.fn(async () => {}),
    rejectRunApproval: vi.fn(async () => {}),
    cancelRun: vi.fn(async () => ({ runId: 'run', status: 'cancelling' as const }))
  };
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    }
  };

  const create = () => new VoiceTaskReview(service, 'run', 'conversation', () => {}, storage);

  return {
    service,
    store,
    create,
    review: create()
  };
}

describe('Voice task review', () => {
  it('retries an unconfirmed clarification with its original identity after remount, without approving', async () => {
    const s = setup();
    const current = snapshot(10);
    current.snapshot.voiceContext = {
      sessionId: 'session',
      taskId: 'task',
      taskRevision: 1,
      holdId: 'hold',
      question: 'Which location?'
    };
    s.service.recoverRun.mockResolvedValue(current);
    const answerVoiceClarification = vi.fn().mockRejectedValueOnce(new Error('Lost response')).mockResolvedValue(undefined);
    Object.assign(s.service, { answerVoiceClarification });

    await s.review.refresh();
    await s.review.answer('Keep Monroe.');

    expect(s.review.answerSubmittedFor).toBeUndefined();
    expect(s.review.retryAnswerText).toBe('Keep Monroe.');

    const first = answerVoiceClarification.mock.calls[0];
    s.review.dispose();
    const replacement = s.create();

    await replacement.refresh();
    await replacement.answer(replacement.retryAnswerText!);

    expect(answerVoiceClarification.mock.calls[1].slice(0, 3)).toEqual(first.slice(0, 3));
    expect(replacement.answerSubmittedFor).toBe('hold');
    expect(s.service.approveRunApproval).not.toHaveBeenCalled();
    expect(s.service.cancelRun).not.toHaveBeenCalled();
  });

  it('never approves arguments that changed after the user reviewed them', async () => {
    const s = setup();

    await s.review.refresh();

    s.service.recoverRun.mockResolvedValue(snapshot(11, { ...approval, gatedToolCalls: [{ ...approval.gatedToolCalls[0], toolArgumentsHash: 'two' }] }));

    await s.review.decide('approval', 'approve');

    expect(s.service.approveRunApproval).not.toHaveBeenCalled();
    expect(s.review.error).toContain('changed');
  });

  it('an uncertain decision stays blocked after refresh and remount, until the exact request resolves', async () => {
    const s = setup();

    await s.review.refresh();

    s.service.approveRunApproval.mockRejectedValue(new Error('Lost response'));

    await s.review.decide('approval', 'approve');
    await s.review.decide('approval', 'approve');

    s.review.dispose();
    const replacement = s.create();

    await replacement.refresh();
    await replacement.decide('approval', 'reject');

    expect(s.service.approveRunApproval).toHaveBeenCalledTimes(1);
    expect(s.service.rejectRunApproval).not.toHaveBeenCalled();
    expect(replacement.decision).toBe('approve');

    s.service.recoverRun.mockResolvedValue(snapshot(12, { ...approval, status: 'approved' }));

    await replacement.refresh();

    expect(replacement.decision).toBeNull();
    expect(s.store.size).toBe(0);
  });

  it('old snapshots and late active state cannot overwrite a completed task', async () => {
    const s = setup();

    await s.review.refresh();

    s.service.recoverRun.mockResolvedValue(snapshot(9));

    expect(await s.review.refresh()).toBe(false);

    s.service.recoverRun.mockResolvedValue(snapshot(12, null, 'completed'));

    await s.review.refresh();

    s.service.recoverRun.mockResolvedValue(snapshot(12));

    await s.review.refresh();

    expect(s.review.state?.run.status).toBe('completed');
  });

  it('End Call disposes review without cancelling accepted work or sending a late approval', async () => {
    const s = setup();

    await s.review.refresh();

    let complete!: (value: RecoverRunResponse) => void;
    s.service.recoverRun.mockImplementation(() => new Promise(resolve => {
      complete = resolve;
    }));
    const decide = s.review.decide('approval', 'approve');
    s.review.dispose();
    complete(snapshot(11));

    await decide;

    expect(s.service.approveRunApproval).not.toHaveBeenCalled();
    expect(s.service.cancelRun).not.toHaveBeenCalled();
  });

  it('refuses foreign conversation state', async () => {
    const s = setup();
    const foreign = snapshot(10);
    foreign.snapshot.conversationId = 'foreign';
    s.service.recoverRun.mockResolvedValue(foreign);

    await expect(s.review.refresh()).rejects.toThrow('identity');
    expect(s.review.state).toBeUndefined();
  });
});
