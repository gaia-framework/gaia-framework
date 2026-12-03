import { expect } from 'chai';
import { delegatedOutputCap, isAccountedModelRequest, modelRequestOptions } from './ModelRequestPolicy.js';
import type { ToolExecutionContext } from '../../../../domain/models/tools/ToolExecutionContext.js';

describe('physical model request policy', () => {
  it('disables SDK retry amplification for an ordinary version-one task', () => {
    const context: ToolExecutionContext = {
      userId: 'owner',
      execution: {
        version: 1, durable: true, maxToolCallRounds: null, maxDurationMs: null,
      }
    };

    expect(isAccountedModelRequest(context)).to.equal(true);
    expect(modelRequestOptions(undefined, context)).to.deep.equal({ maxRetries: 0 });
    expect(delegatedOutputCap(undefined, context)).to.equal(8192);
    expect(delegatedOutputCap(1200, context)).to.equal(1200);
  });

  it('keeps the same single-dispatch policy for delegated Runs', () => {
    expect(modelRequestOptions(undefined, { userId: 'owner', subagentBudget: true })).to.deep.equal({ maxRetries: 0 });
    expect(modelRequestOptions(undefined, { userId: 'owner', subagentCoordination: true })).to.deep.equal({ maxRetries: 0 });
  });

  it('preserves legacy retry configuration and caller cancellation', () => {
    const cancellation = new AbortController();

    expect(modelRequestOptions()).to.be.undefined;
    expect(modelRequestOptions(cancellation.signal)).to.deep.equal({ signal: cancellation.signal });
    expect(delegatedOutputCap(undefined)).to.be.undefined;
  });
});
