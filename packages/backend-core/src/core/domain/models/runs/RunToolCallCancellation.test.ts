import { expect } from 'chai';
import type { RunToolCallCheckpoint } from './RunApproval.js';
import { cancelUnclaimedToolCall, isCancelledToolCall } from './RunToolCallCancellation.js';

const pending: RunToolCallCheckpoint = {
  providerCallId: 'call',
  toolName: 'calculator',
  toolArguments: { left: 19, right: 6 },
  toolArgumentsHash: 'hash',
  approvalRequired: true,
  approvalStatus: 'pending',
  executionStatus: 'pending'
};

describe('Unclaimed tool call cancellation', () => {
  for (const approvalStatus of ['pending', 'approved', 'not_required'] as const)
    it(`cancels unclaimed ${approvalStatus} calls without changing arguments or consent`, () => {
      const original = {
        ...pending,
        approvalStatus
      };
      const cancelled = cancelUnclaimedToolCall(original);

      expect(isCancelledToolCall(cancelled)).to.equal(true);
      expect(cancelled.toolArguments).to.equal(original.toolArguments);
      expect(cancelled.approvalStatus).to.equal(approvalStatus);
      expect(original.executionStatus).to.equal('pending');
      expect(cancelUnclaimedToolCall(cancelled)).to.equal(cancelled);
    });
  for (const executionStatus of ['executing', 'succeeded', 'failed', 'skipped'] as const)
    it(`preserves ${executionStatus} and its actual outcome`, () => {
      const original = {
        ...pending,
        executionStatus,
        output: 114
      };

      expect(cancelUnclaimedToolCall(original)).to.equal(original);
      expect(isCancelledToolCall(original)).to.equal(false);
    });

  it('keeps rejection distinct and never overwrites recorded or uncertain outcomes', () => {
    for (const original of [{
      ...pending,
      approvalStatus: 'rejected' as const
    },
    {
      ...pending,
      output: 0
    }, {
      ...pending,
      error: { code: 'uncertain' }
    }])
      expect(cancelUnclaimedToolCall(original)).to.equal(original);
  });
});
