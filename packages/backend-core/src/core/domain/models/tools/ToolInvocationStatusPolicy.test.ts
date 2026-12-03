import { expect } from 'chai';
import type { ToolInvocationContentItem, ToolInvocationStatus } from '../messages/Message.js';
import { acceptsToolInvocationStatus, mergeToolInvocationContent } from './ToolInvocationStatusPolicy.js';

describe('Tool invocation status progression', () => {
  const stages: ToolInvocationStatus[] = ['started', 'requires_approval', 'approved', 'executing'];
  const terminal: ToolInvocationStatus[] = ['completed', 'failed', 'rejected', 'denied', 'cancelled'];

  for (const [index, current] of stages.entries()) {
    it(`advances ${current} without accepting earlier phases`, () => {
      for (const [nextIndex, next] of stages.entries()) {
        expect(acceptsToolInvocationStatus(current, next)).to.equal(nextIndex >= index);
      }
      for (const next of terminal) {
        const conflictingDecision = ['approved', 'executing'].includes(current) && ['rejected', 'denied'].includes(next);

        expect(acceptsToolInvocationStatus(current, next)).to.equal(!conflictingDecision && !(current === 'executing' && next === 'cancelled'));
      }
    });
  }
  for (const current of terminal) {
    it(`keeps ${current} terminal and rejects conflicting outcomes`, () => {
      for (const next of [...stages, ...terminal]) {
        expect(acceptsToolInvocationStatus(current, next)).to.equal(current === next);
      }
    });
  }
  it('preserves display fields while clearing stale approval data', () => {
    const current: ToolInvocationContentItem = {
      type: 'tool_invocation', toolInvocationId: 'tool', contentItemId: 'content',
      toolId: 'camera', functionName: 'snapshot', status: 'requires_approval',
      displayArguments: { value: { source: 'camera' } },
    };
    const incoming = { ...current, status: 'executing' as const, displayArguments: undefined };
    const result = mergeToolInvocationContent(current, incoming);
    expect(result.status).to.equal('executing');
    expect(result.displayArguments).to.deep.equal(current.displayArguments);
    expect(result.pendingApproval).to.be.undefined;
    expect(mergeToolInvocationContent(result, current)).to.equal(result);
  });
});
